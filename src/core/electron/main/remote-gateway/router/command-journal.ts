import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMMAND_JOURNAL_RETENTION_MS, type RemoteMethod } from '../../../../../../packages/remote-protocol/src'

export type RemoteCommandStatus = 'accepted' | 'running' | 'completed' | 'failed' | 'unknown'

export interface RemoteCommandRecord {
  deviceId: string
  requestId: string
  method: RemoteMethod
  status: RemoteCommandStatus
  runId?: string
  result?: unknown
  error?: string
  createdAt: number
  updatedAt: number
}

const COMPACT_THRESHOLD = 5000

/**
 * 变更类命令的持久幂等记录（§7.3）：跨网关重启仍能识别重复 requestId。
 * `accepted` 但进程崩溃/重启的记录在加载时标记 unknown，不自动重放（at-most-once）。
 */
export class CommandJournal {
  private readonly filePath: string
  private readonly now: () => number
  private records = new Map<string, RemoteCommandRecord>()
  private lineCount = 0

  constructor(storageDir: string, options?: { now?: () => number }) {
    mkdirSync(storageDir, { recursive: true })
    this.filePath = join(storageDir, 'commands.jsonl')
    this.now = options?.now ?? Date.now
    this.load()
  }

  get(deviceId: string, requestId: string): RemoteCommandRecord | null {
    const record = this.records.get(keyOf(deviceId, requestId))
    return record ? { ...record } : null
  }

  begin(deviceId: string, requestId: string, method: RemoteMethod): RemoteCommandRecord {
    const existing = this.get(deviceId, requestId)
    if (existing) return existing
    const record: RemoteCommandRecord = {
      deviceId,
      requestId,
      method,
      status: 'accepted',
      createdAt: this.now(),
      updatedAt: this.now(),
    }
    this.records.set(keyOf(deviceId, requestId), record)
    this.append(record)
    return { ...record }
  }

  markRunning(deviceId: string, requestId: string, runId?: string): void {
    this.update(deviceId, requestId, { status: 'running', ...(runId ? { runId } : {}) })
  }

  complete(deviceId: string, requestId: string, result: unknown): void {
    this.update(deviceId, requestId, { status: 'completed', result })
  }

  fail(deviceId: string, requestId: string, error: string): void {
    this.update(deviceId, requestId, { status: 'failed', error })
  }

  private update(deviceId: string, requestId: string, patch: Partial<RemoteCommandRecord>): void {
    const record = this.records.get(keyOf(deviceId, requestId))
    if (!record) return
    Object.assign(record, patch, { updatedAt: this.now() })
    this.append(record)
  }

  private append(record: RemoteCommandRecord): void {
    this.lineCount += 1
    try {
      writeFileSync(this.filePath, `${JSON.stringify(record)}\n`, { flag: 'a' })
    } catch {
      return
    }
    if (this.lineCount > COMPACT_THRESHOLD) this.compact()
  }

  private compact(): void {
    const lines = [...this.records.values()].map((record) => JSON.stringify(record))
    const tempPath = `${this.filePath}.tmp-${process.pid}`
    writeFileSync(tempPath, lines.length > 0 ? `${lines.join('\n')}\n` : '')
    renameSync(tempPath, this.filePath)
    this.lineCount = lines.length
  }

  private load(): void {
    if (!existsSync(this.filePath)) return
    let lines: string[] = []
    try {
      lines = readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean)
    } catch {
      return
    }
    const cutoff = this.now() - COMMAND_JOURNAL_RETENTION_MS
    let dropped = false
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as RemoteCommandRecord
        if (!parsed || typeof parsed.deviceId !== 'string' || typeof parsed.requestId !== 'string') continue
        if (parsed.createdAt < cutoff) {
          dropped = true
          continue
        }
        if (parsed.status === 'accepted' || parsed.status === 'running') {
          // 上次进程没走到终态：结果未知，等待客户端核对快照，不自动重放。
          parsed.status = 'unknown'
          parsed.updatedAt = this.now()
          dropped = true
        }
        this.records.set(keyOf(parsed.deviceId, parsed.requestId), parsed)
      } catch {
        // 跳过损坏行。
      }
    }
    this.lineCount = lines.length
    if (dropped) this.compact()
  }
}

function keyOf(deviceId: string, requestId: string): string {
  return `${deviceId}\u0000${requestId}`
}
