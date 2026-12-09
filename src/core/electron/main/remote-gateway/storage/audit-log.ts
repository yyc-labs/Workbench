import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RemoteGatewayLogEntry, RemoteGatewayLogLevel } from '../../../../shared/remoteGateway/types'

const MAX_LOG_ENTRIES = 200

/** 网关审计日志：只记身份/方法/结果，不记私钥、challenge、正文。 */
export class GatewayAuditLog {
  private readonly filePath: string
  private entries: RemoteGatewayLogEntry[] = []

  constructor(storageDir: string) {
    mkdirSync(storageDir, { recursive: true })
    this.filePath = join(storageDir, 'audit.jsonl')
    this.load()
  }

  write(level: RemoteGatewayLogLevel, message: string): RemoteGatewayLogEntry {
    const entry: RemoteGatewayLogEntry = { at: Date.now(), level, message }
    this.entries.push(entry)
    if (this.entries.length > MAX_LOG_ENTRIES * 4) this.compact()
    try {
      writeFileSync(this.filePath, `${JSON.stringify(entry)}\n`, { flag: 'a' })
    } catch {
      // 审计写失败不阻断网关运行。
    }
    return entry
  }

  recent(limit = MAX_LOG_ENTRIES): RemoteGatewayLogEntry[] {
    return this.entries.slice(-limit)
  }

  private compact(): void {
    this.entries = this.entries.slice(-MAX_LOG_ENTRIES)
    const tempPath = `${this.filePath}.tmp-${process.pid}`
    writeFileSync(tempPath, this.entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    renameSync(tempPath, this.filePath)
  }

  private load(): void {
    if (!existsSync(this.filePath)) return
    try {
      const lines = readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean).slice(-MAX_LOG_ENTRIES)
      const entries: RemoteGatewayLogEntry[] = []
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as RemoteGatewayLogEntry
          if (parsed && typeof parsed.message === 'string') entries.push(parsed)
        } catch {
          // 跳过损坏行。
        }
      }
      this.entries = entries
    } catch {
      this.entries = []
    }
  }
}
