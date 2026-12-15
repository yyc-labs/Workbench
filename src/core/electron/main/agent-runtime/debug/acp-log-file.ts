/**
 * ACP 通信日志落盘（可选开关，默认关闭）。
 *
 * 只在用户显式开启时创建：每条 append 写一行 JSON（JSONL），便于用 jq / node 解析。
 * 不进内存缓冲、不做额外聚合，关闭时整条链路零开销。
 * 写入失败一律吞掉——日志永远不能影响 Agent 通信。
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AcpLogEntry } from './acp-log-store'

export interface AcpLogFileWriterOptions {
  /** 单文件上限，超过后轮转；默认 16MB。 */
  maxBytes?: number
  /** 保留的历史份数（.1 最新，.N 最旧）；默认 3。 */
  keep?: number
}

const DEFAULT_MAX_BYTES = 16 * 1024 * 1024
const DEFAULT_KEEP = 3

export class AcpLogFileWriter {
  private readonly filePath: string
  private readonly maxBytes: number
  private readonly keep: number
  private ensured = false

  constructor(filePath: string, options: AcpLogFileWriterOptions = {}) {
    this.filePath = filePath
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? DEFAULT_MAX_BYTES))
    this.keep = Math.max(1, Math.min(10, Math.floor(options.keep ?? DEFAULT_KEEP)))
  }

  get path(): string {
    return this.filePath
  }

  /** 写一条已脱敏的日志。agentId 用于区分 Qoder CN / CodeBuddy / 自定义 Agent。 */
  append(entry: AcpLogEntry, agentId: string): void {
    try {
      this.ensureDir()
      this.rotateIfNeeded()
      const line = JSON.stringify({
        ts: entry.at,
        iso: new Date(entry.at).toISOString(),
        seq: entry.seq,
        agentId,
        direction: entry.direction,
        kind: entry.kind,
        ...(entry.method ? { method: entry.method } : {}),
        ...(entry.requestId !== undefined ? { requestId: entry.requestId } : {}),
        payload: entry.payloadText,
        ...(entry.errorCode !== undefined ? { errorCode: entry.errorCode } : {}),
        ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
        redacted: entry.redacted,
      })
      appendFileSync(this.filePath, `${line}\n`, 'utf8')
    } catch {
      /* 落盘失败不影响通信 */
    }
  }

  private ensureDir(): void {
    if (this.ensured) return
    mkdirSync(dirname(this.filePath), { recursive: true })
    this.ensured = true
  }

  private rotateIfNeeded(): void {
    if (!existsSync(this.filePath)) return
    let size = 0
    try {
      size = statSync(this.filePath).size
    } catch {
      return
    }
    if (size < this.maxBytes) return
    try {
      if (existsSync(`${this.filePath}.${this.keep}`)) unlinkSync(`${this.filePath}.${this.keep}`)
      for (let index = this.keep - 1; index >= 1; index -= 1) {
        const from = `${this.filePath}.${index}`
        if (existsSync(from)) renameSync(from, `${this.filePath}.${index + 1}`)
      }
      renameSync(this.filePath, `${this.filePath}.1`)
    } catch {
      /* 轮转失败就继续追加写，不阻塞通信 */
    }
  }
}
