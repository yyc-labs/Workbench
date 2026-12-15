/**
 * Host 写入备份（G7 / G11，docs/reference/agent-runtime-architecture.md §8.1 fs 行）。
 *
 * 备份由「内容文件 + 元数据 JSON」组成：内容文件用唯一 id 命名，避免 basename /
 * 同毫秒冲突；元数据记录原始完整路径、会话归属、大小与 sha256，供工具卡恢复。
 * 链接 / 超大对象不落备份，由调用方按 permanent 收尾（审批提示不可撤销）。
 */
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { AgentHostBackupRecord } from '../../../../shared/agentRuntime/runtimeApi'
import { sessionRefKey } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentSessionRef } from '../../../../shared/agentRuntime/types'

export interface HostBackupStoreOptions {
  rootDir: string
  now?: () => number
  createId?: () => string
  /** sessionId（协议字段）→ 完整会话引用；查不到时不写 sessionRef。 */
  resolveSessionRef?: (sessionId: string) => AgentSessionRef | undefined
  /** 超过该体积不备份，默认 10MiB。 */
  maxBackupBytes?: number
}

export interface CreateHostBackupInput {
  path: string
  sessionId?: string
  toolCallId?: string
}

export interface HostBackupCreateResult {
  record?: AgentHostBackupRecord
  /** true = 新文件无需备份；false 缺省。 */
  skipped?: boolean
  /** true = 链接 / 超大，无法可靠备份，调用方应提示不可撤销。 */
  permanent?: boolean
  reason?: string
}

const DEFAULT_MAX_BACKUP_BYTES = 10 * 1024 * 1024
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const META_SUFFIX = '.json'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRecord(value: unknown): AgentHostBackupRecord | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id : ''
  const originalPath = typeof value.originalPath === 'string' ? value.originalPath : ''
  const backupPath = typeof value.backupPath === 'string' ? value.backupPath : ''
  if (!SAFE_ID.test(id) || !originalPath || !backupPath) return null
  if (typeof value.createdAt !== 'number' || typeof value.size !== 'number' || typeof value.sha256 !== 'string') return null
  const ref = value.sessionRef
  const sessionRef =
    isRecord(ref) && typeof ref.agentId === 'string' && typeof ref.connectionId === 'string' && typeof ref.sessionId === 'string' ? ({ agentId: ref.agentId, connectionId: ref.connectionId, projectId: typeof ref.projectId === 'string' ? ref.projectId : null, sessionId: ref.sessionId } as AgentSessionRef) : undefined
  return {
    id,
    originalPath,
    backupPath,
    ...(sessionRef ? { sessionRef } : {}),
    ...(typeof value.toolCallId === 'string' && value.toolCallId ? { toolCallId: value.toolCallId } : {}),
    createdAt: value.createdAt,
    size: value.size,
    sha256: value.sha256,
  }
}

export class HostBackupStore {
  private readonly rootDir: string
  private readonly now: () => number
  private readonly createId: () => string
  private readonly resolveSessionRef: ((sessionId: string) => AgentSessionRef | undefined) | undefined
  private readonly maxBackupBytes: number

  constructor(options: HostBackupStoreOptions) {
    this.rootDir = options.rootDir
    this.now = options.now ?? (() => Date.now())
    this.createId = options.createId ?? (() => randomUUID())
    this.resolveSessionRef = options.resolveSessionRef
    this.maxBackupBytes = Math.max(1024, Math.floor(options.maxBackupBytes ?? DEFAULT_MAX_BACKUP_BYTES))
  }

  private metaPath(id: string): string {
    return join(this.rootDir, `${id}${META_SUFFIX}`)
  }

  private blobPath(id: string): string {
    return join(this.rootDir, `${id}.bak`)
  }

  async create(input: CreateHostBackupInput): Promise<HostBackupCreateResult> {
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(input.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { skipped: true }
      throw error
    }
    if (info.isSymbolicLink()) return { permanent: true, reason: 'symlink' }
    if (info.size > this.maxBackupBytes) return { permanent: true, reason: 'too-large' }

    await mkdir(this.rootDir, { recursive: true })
    const id = this.createId()
    if (!SAFE_ID.test(id)) throw new Error(`Invalid backup id: ${id}`)
    const backupPath = this.blobPath(id)
    const tempBlob = `${backupPath}.tmp`
    await copyFile(input.path, tempBlob)
    await rename(tempBlob, backupPath).catch(async (error) => {
      await rm(tempBlob, { force: true }).catch(() => undefined)
      throw error
    })

    const content = await readFile(backupPath)
    const record: AgentHostBackupRecord = {
      id,
      originalPath: input.path,
      backupPath,
      ...(input.sessionId && this.resolveSessionRef?.(input.sessionId) ? { sessionRef: this.resolveSessionRef(input.sessionId) } : {}),
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      createdAt: this.now(),
      size: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    }
    const metaPath = this.metaPath(id)
    const tempMeta = `${metaPath}.tmp`
    try {
      await writeFile(tempMeta, JSON.stringify(record), 'utf8')
      await rename(tempMeta, metaPath)
    } catch (error) {
      await rm(tempMeta, { force: true }).catch(() => undefined)
      await rm(backupPath, { force: true }).catch(() => undefined)
      throw error
    }
    return { record }
  }

  async list(filter: { sessionRef?: AgentSessionRef; originalPath?: string; limit?: number } = {}): Promise<AgentHostBackupRecord[]> {
    let names: string[]
    try {
      names = await readdir(this.rootDir)
    } catch {
      return []
    }
    const key = filter.sessionRef ? sessionRefKey(filter.sessionRef) : null
    const records: AgentHostBackupRecord[] = []
    for (const name of names) {
      if (!name.endsWith(META_SUFFIX)) continue
      const id = name.slice(0, -META_SUFFIX.length)
      if (!SAFE_ID.test(id)) continue
      let parsed: AgentHostBackupRecord | null = null
      try {
        parsed = parseRecord(JSON.parse(await readFile(join(this.rootDir, name), 'utf8')))
      } catch {
        continue
      }
      if (!parsed) continue
      if (key && (!parsed.sessionRef || sessionRefKey(parsed.sessionRef) !== key)) continue
      if (filter.originalPath && parsed.originalPath !== filter.originalPath) continue
      records.push(parsed)
    }
    records.sort((left, right) => right.createdAt - left.createdAt)
    return filter.limit && filter.limit > 0 ? records.slice(0, filter.limit) : records
  }

  async get(id: string): Promise<{ record: AgentHostBackupRecord; size: number } | null> {
    if (!SAFE_ID.test(id)) return null
    let record: AgentHostBackupRecord | null = null
    try {
      record = parseRecord(JSON.parse(await readFile(this.metaPath(id), 'utf8')))
    } catch {
      return null
    }
    if (!record) return null
    // 元数据可能被外部篡改：只允许恢复本目录内的备份内容。
    const root = resolve(this.rootDir)
    const blob = resolve(record.backupPath)
    if (!blob.startsWith(`${root}${sep}`)) return null
    try {
      const info = await stat(record.backupPath)
      if (!info.isFile()) return null
      // 恢复前校验内容未损坏 / 未被替换；不匹配按不可恢复处理。
      const content = await readFile(record.backupPath)
      const digest = createHash('sha256').update(content).digest('hex')
      if (digest !== record.sha256) return null
      return { record, size: info.size }
    } catch {
      return null
    }
  }
}
