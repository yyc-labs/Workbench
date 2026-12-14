/**
 * Host 文件服务（docs/reference/agent-runtime-architecture.md §8.1 / §8.2）。
 *
 * 项目内直读直写；项目外必须显式审批。写前备份、单次读写体积上限，
 * 路径 containment 由 path-security 统一完成（realpath / Junction / 大小写）。
 */
import { resolveContainedPath } from './path-security'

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
}

export interface HostFilesystemDeps {
  /** 允许直接访问的根（项目 cwd + additionalDirectories） */
  roots: () => readonly string[]
  realpath: (path: string) => Promise<string>
  readFile: (path: string) => Promise<string>
  writeFile: (path: string, content: string) => Promise<void>
  /** 写前备份（失败应抛错，阻止写入） */
  backup?: (path: string) => Promise<void>
  /** 项目外审批；null/false 表示拒绝 */
  approve?: (input: HostApprovalInput) => Promise<boolean>
  maxReadBytes?: number
  maxWriteBytes?: number
}

export interface ReadTextFileParams {
  path: string
  /** 1-based 起始行 */
  line?: number
  limit?: number
  sessionId?: string
}

export interface ReadTextFileResult {
  content: string
}

export interface WriteTextFileParams {
  path: string
  content: string
  sessionId?: string
}

const DEFAULT_MAX_BYTES = 1024 * 1024

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

export class HostFilesystemService {
  private readonly deps: HostFilesystemDeps

  constructor(deps: HostFilesystemDeps) {
    this.deps = deps
  }

  private async resolve(path: string, operation: 'read' | 'write', allowMissing: boolean, sessionId?: string): Promise<string> {
    const resolution = await resolveContainedPath({
      candidate: path,
      roots: this.deps.roots(),
      realpath: this.deps.realpath,
      allowMissing,
    })
    if (resolution.ok && resolution.path) return resolution.path
    if (resolution.reason === 'invalid') throw new HostServiceError('invalid', `Invalid path: ${path}`)
    const approved = (await this.deps.approve?.({ operation, path, ...(sessionId ? { sessionId } : {}) })) ?? false
    if (!approved) throw new HostServiceError('outside', `Path is outside allowed roots: ${path}`)
    return this.deps.realpath(path).catch(() => path)
  }

  async readTextFile(params: ReadTextFileParams): Promise<ReadTextFileResult> {
    const path = await this.resolve(params.path, 'read', false, params.sessionId)
    const content = await this.deps.readFile(path).catch((error: unknown) => {
      throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
    })
    const maxBytes = this.deps.maxReadBytes ?? DEFAULT_MAX_BYTES
    if (byteLength(content) > maxBytes) throw new HostServiceError('too-large', `File exceeds read limit: ${params.path}`)
    if (params.line === undefined && params.limit === undefined) return { content }
    const start = Math.max(0, Math.floor((params.line ?? 1) - 1))
    const lines = content.split('\n')
    const limit = params.limit === undefined ? lines.length : Math.max(0, Math.floor(params.limit))
    return { content: lines.slice(start, start + limit).join('\n') }
  }

  async writeTextFile(params: WriteTextFileParams): Promise<void> {
    const maxBytes = this.deps.maxWriteBytes ?? DEFAULT_MAX_BYTES
    if (byteLength(params.content) > maxBytes) throw new HostServiceError('too-large', `Write exceeds limit: ${params.path}`)
    const path = await this.resolve(params.path, 'write', true, params.sessionId)
    try {
      await this.deps.backup?.(path)
    } catch (error) {
      throw new HostServiceError('io', `Backup failed, write aborted: ${error instanceof Error ? error.message : String(error)}`)
    }
    await this.deps.writeFile(path, params.content).catch((error: unknown) => {
      throw new HostServiceError('io', error instanceof Error ? error.message : String(error))
    })
  }
}
