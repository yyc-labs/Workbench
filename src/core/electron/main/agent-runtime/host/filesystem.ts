/**
 * Host 文件服务（docs/reference/agent-runtime-architecture.md §8.1 / §8.2）。
 *
 * 项目内直读直写；项目外必须显式审批。写前备份、单次读写体积上限，
 * 路径 containment 由 path-security 统一完成（realpath / Junction / 大小写）。
 *
 * 写路径安全（D4/D9）：写命中项目排除规则直接 denied，不提供审批绕过；
 * TOCTOU 按 best-effort 处理——读走已打开句柄，写前比对打开前后 dev/ino，
 * Windows 仍存在极小剩余窗口（见架构文档）。
 */
import { resolveContainedPath } from './path-security'
import type { HostRequestScope } from './scope'

export type HostServiceErrorCode = 'outside' | 'denied' | 'too-large' | 'invalid' | 'io'

export class HostServiceError extends Error {
  readonly code: HostServiceErrorCode

  constructor(code: HostServiceErrorCode, message: string) {
    super(message)
    this.name = 'HostServiceError'
    this.code = code
  }
}

export interface HostApprovalInput {
  operation: 'read' | 'write' | 'terminal'
  path?: string
  command?: string
  bytes?: number
  /** 发起请求的 ACP 会话：审批卡与网关据此标注归属。 */
  sessionId?: string
  /** 目标无法备份（链接 / 超大）：审批卡提示不可撤销。 */
  permanent?: boolean
}

export interface HostFileStat {
  isSymbolicLink: boolean
  isFile: boolean
  size: number
  dev?: number
  ino?: number
}

export interface HostFileHandle {
  stat: () => Promise<HostFileStat>
  /** 已打开句柄读取全文（TOCTOU best-effort：读到的一定是校验后打开的对象）。 */
  readAll: () => Promise<string>
  /** 通过同一句柄写入全文。 */
  write: (content: string) => Promise<void>
  close: () => Promise<void>
}

export interface HostBackupInput {
  path: string
  sessionId?: string
}

export interface HostBackupOutcome {
  skipped?: boolean
  /** 无法可靠备份（链接 / 超大）：跳过备份但需要提示不可撤销。 */
  permanent?: boolean
  reason?: string
  backupId?: string
}

export interface HostFilesystemDeps {
  /** 允许直接访问的根（当前会话项目 cwd + additionalDirectories）；找不到会话时用连接 scope 兜底。 */
  roots: (sessionId?: string, scope?: HostRequestScope) => readonly string[]
  realpath: (path: string) => Promise<string>
  /** 兼容路径读取；注入 open 时优先走句柄。 */
  readFile?: (path: string) => Promise<string>
  /** 兼容路径写入；注入 open 时优先走句柄。 */
  writeFile?: (path: string, content: string) => Promise<void>
  /** 目标状态：存在性、软链接与大小判定（写前备份 / permanent 提示）。 */
  lstat?: (path: string) => Promise<HostFileStat>
  /** 句柄级读写（TOCTOU best-effort）。 */
  open?: (path: string, flags: 'r' | 'w') => Promise<HostFileHandle>
  /** 写前备份（失败应抛错，阻止写入）。 */
  backup?: (input: HostBackupInput) => Promise<HostBackupOutcome | void>
  /** 项目内写入排除规则（只有写生效，D9）；返回 true 直接 denied。 */
  isWriteExcluded?: (absolutePath: string) => boolean
  /** 项目外审批；null/false 表示拒绝 */
  approve?: (input: HostApprovalInput) => Promise<boolean>
  maxReadBytes?: number
  maxWriteBytes?: number
  /** 超过该体积不备份（默认 10MiB），审批上下文标记 permanent。 */
  maxBackupBytes?: number
}

export interface ReadTextFileParams {
  path: string
  /** 1-based 起始行 */
  line?: number
  limit?: number
  sessionId?: string
  scope?: HostRequestScope
}

export interface ReadTextFileResult {
  content: string
}

export interface WriteTextFileParams {
  path: string
  content: string
  sessionId?: string
  scope?: HostRequestScope
}

const DEFAULT_MAX_BYTES = 1024 * 1024
const DEFAULT_MAX_BACKUP_BYTES = 10 * 1024 * 1024

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

export class HostFilesystemService {
  private readonly deps: HostFilesystemDeps

  constructor(deps: HostFilesystemDeps) {
    this.deps = deps
  }

  private async resolve(path: string, operation: 'read' | 'write', allowMissing: boolean, options: { sessionId?: string; permanent?: boolean; scope?: HostRequestScope } = {}): Promise<string> {
    const { sessionId, permanent, scope } = options
    const resolution = await resolveContainedPath({
      candidate: path,
      roots: this.deps.roots(sessionId, scope),
      realpath: this.deps.realpath,
      allowMissing,
    })
    if (resolution.ok && resolution.path) return resolution.path
    if (resolution.reason === 'invalid') throw new HostServiceError('invalid', `Invalid path: ${path}`)
    const approved =
      (await this.deps.approve?.({
        operation,
        path,
        ...(sessionId ? { sessionId } : {}),
        ...(permanent ? { permanent: true } : {}),
      })) ?? false
    if (!approved) throw new HostServiceError('outside', `Path is outside allowed roots: ${path}`)
    return this.deps.realpath(path).catch(() => path)
  }

  /** 目标现状：不存在返回 null；NUL 路径留给 resolve 判 invalid。 */
  private async inspectTarget(path: string): Promise<HostFileStat | null> {
    if (!this.deps.lstat || path.includes('\u0000')) return null
    try {
      return await this.deps.lstat(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
    }
  }

  async readTextFile(params: ReadTextFileParams): Promise<ReadTextFileResult> {
    const path = await this.resolve(params.path, 'read', false, { sessionId: params.sessionId, scope: params.scope })
    const content = await this.readContent(path, params.path)
    const maxBytes = this.deps.maxReadBytes ?? DEFAULT_MAX_BYTES
    if (byteLength(content) > maxBytes) throw new HostServiceError('too-large', `File exceeds read limit: ${params.path}`)
    if (params.line === undefined && params.limit === undefined) return { content }
    const start = Math.max(0, Math.floor((params.line ?? 1) - 1))
    const lines = content.split('\n')
    const limit = params.limit === undefined ? lines.length : Math.max(0, Math.floor(params.limit))
    return { content: lines.slice(start, start + limit).join('\n') }
  }

  private async readContent(path: string, originalPath: string): Promise<string> {
    if (this.deps.open) {
      const handle = await this.deps.open(path, 'r').catch((error: unknown) => {
        throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
      })
      try {
        return await handle.readAll()
      } finally {
        await handle.close().catch(() => undefined)
      }
    }
    if (!this.deps.readFile) throw new HostServiceError('io', 'Read is not configured')
    return this.deps.readFile(path).catch((error: unknown) => {
      throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
    })
  }

  async writeTextFile(params: WriteTextFileParams): Promise<void> {
    const maxBytes = this.deps.maxWriteBytes ?? DEFAULT_MAX_BYTES
    if (byteLength(params.content) > maxBytes) throw new HostServiceError('too-large', `Write exceeds limit: ${params.path}`)

    // 先看原始目标（realpath 之后软链接已被解析，只有原始路径能判定链接）。
    const target = await this.inspectTarget(params.path)
    const maxBackupBytes = this.deps.maxBackupBytes ?? DEFAULT_MAX_BACKUP_BYTES
    const permanent = target ? target.isSymbolicLink || target.size > maxBackupBytes : false

    const path = await this.resolve(params.path, 'write', true, { sessionId: params.sessionId, permanent, scope: params.scope })
    if (this.deps.isWriteExcluded?.(path)) throw new HostServiceError('denied', `Path is excluded from writes: ${params.path}`)

    if (target && !permanent) {
      try {
        const outcome = await this.deps.backup?.({ path, ...(params.sessionId ? { sessionId: params.sessionId } : {}) })
        void outcome
      } catch (error) {
        throw new HostServiceError('io', `Backup failed, write aborted: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    await this.writeContent(path, params.content, target)
  }

  private async writeContent(path: string, content: string, target: HostFileStat | null): Promise<void> {
    if (this.deps.open) {
      const handle = await this.deps.open(path, 'w').catch((error: unknown) => {
        throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
      })
      try {
        // TOCTOU best-effort：打开后拿 fstat 与打开前 lstat 比对；dev/ino 都可用才比较。
        if (target?.dev && target.ino) {
          const opened = await handle.stat()
          if (opened.dev && opened.ino && (opened.dev !== target.dev || opened.ino !== target.ino)) {
            throw new HostServiceError('io', `Target changed between check and write: ${path}`)
          }
        }
        await handle.write(content)
      } finally {
        await handle.close().catch(() => undefined)
      }
      return
    }
    if (!this.deps.writeFile) throw new HostServiceError('io', 'Write is not configured')
    await this.deps.writeFile(path, content).catch((error: unknown) => {
      throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
    })
  }
}
