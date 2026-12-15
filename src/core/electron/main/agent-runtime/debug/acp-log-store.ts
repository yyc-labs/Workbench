/**
 * ACP 通信日志环形缓冲（docs/reference/agent-runtime-architecture.md §5.5 / §12）。
 *
 * 上限与 Zed 同量级：默认 2000 条，并加字节上限；写入前统一脱敏，
 * 调试面板只读，原始日志仅显式开启（本模块不提供绕过脱敏的入口）。
 *
 * 脱敏规则与事件存储共用 `shared/agentRuntime/redaction.ts`；本模块只额外做
 * 「隐藏 fs 正文 + 超长字符串截断」的调试口径包装。
 */
import { byteLength, redactAgentPayload } from '../../../../shared/agentRuntime/redaction'

export type AcpLogDirection = 'incoming' | 'outgoing' | 'stderr'
export type AcpLogKind = 'request' | 'response' | 'notification' | 'error' | 'stderr'

export interface AcpLogInput {
  direction: AcpLogDirection
  kind: AcpLogKind
  method?: string
  requestId?: string | number
  payload: unknown
  errorCode?: number
  durationMs?: number
}

export interface AcpLogEntry extends AcpLogInput {
  seq: number
  at: number
  /** 脱敏后的可展示文本 */
  payloadText: string
  payloadBytes: number
  redacted: boolean
}

export interface AcpLogFilter {
  direction?: AcpLogDirection
  kind?: AcpLogKind
  method?: string
  /** 不区分大小写的子串匹配（对 payloadText） */
  contains?: string
}

export interface AcpLogStoreOptions {
  maxEntries?: number
  maxBytes?: number
  now?: () => number
  /** 可选落盘 sink：提供时 append 只写 sink，不再进内存缓冲（生产形态）。 */
  sink?: (entry: AcpLogEntry) => void
  /** 关闭态：append 立即返回，不脱敏、不缓冲、不落盘（默认生产零开销）。 */
  disabled?: boolean
}

const MAX_ENTRIES = 2000
const MAX_BYTES = 8 * 1024 * 1024
/** 单条字符串上限：超出截断，避免一次工具输出把缓冲撑爆 */
export const MAX_LOG_STRING = 8000

/** 调试视图口径：超长字符串截断（事件存储的截断由 event-store 负责）。 */
function truncateLogStrings(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') {
    if (value.length <= MAX_LOG_STRING) return value
    return `${value.slice(0, MAX_LOG_STRING)}…[truncated ${value.length - MAX_LOG_STRING} chars]`
  }
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    return value.map((item) => truncateLogStrings(item, seen))
  }
  if (seen.has(value)) return '[circular]'
  seen.add(value)
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = truncateLogStrings(item, seen)
  }
  return result
}

/** 递归脱敏：秘密字段与文件正文在进入缓冲前就被替换（规则见 shared redactor）。 */
export function redactAcpLogPayload(payload: unknown, method?: string): { value: unknown; redacted: boolean } {
  const { value, redacted } = redactAgentPayload(payload, { redactFileContent: true, method })
  return { value: truncateLogStrings(value), redacted }
}

export class AcpLogStore {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly now: () => number
  private readonly sink: ((entry: AcpLogEntry) => void) | null
  private readonly disabled: boolean
  private readonly entries: AcpLogEntry[] = []
  private totalBytes = 0
  private nextSeq = 1

  constructor(options: AcpLogStoreOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? MAX_ENTRIES))
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? MAX_BYTES))
    this.now = options.now ?? (() => Date.now())
    this.sink = options.sink ?? null
    this.disabled = options.disabled === true
  }

  append(input: AcpLogInput): AcpLogEntry {
    if (this.disabled) {
      // 生产默认态：连脱敏都不做，只维持序号单调，开销降到最低。
      return { ...input, seq: this.nextSeq++, at: this.now(), payloadText: '', payloadBytes: 0, redacted: false }
    }
    const { value, redacted } = redactAcpLogPayload(input.payload, input.method)
    const payloadText =
      typeof value === 'string'
        ? value
        : (() => {
            try {
              return JSON.stringify(value)
            } catch {
              return String(value)
            }
          })()
    const entry: AcpLogEntry = {
      ...input,
      seq: this.nextSeq,
      at: this.now(),
      payloadText,
      payloadBytes: byteLength(payloadText),
      redacted,
    }
    this.nextSeq += 1
    if (this.sink) {
      try {
        this.sink(entry)
      } catch {
        /* sink 失败不影响通信 */
      }
      // 落盘形态不进内存缓冲：省内存，也避免重复保留同一份数据。
      return entry
    }
    this.entries.push(entry)
    this.totalBytes += entry.payloadBytes
    this.evict()
    return entry
  }

  appendStderr(line: string): AcpLogEntry {
    return this.append({ direction: 'stderr', kind: 'stderr', payload: line })
  }

  private evict(): void {
    while (this.entries.length > this.maxEntries || (this.totalBytes > this.maxBytes && this.entries.length > 1)) {
      const removed = this.entries.shift()
      if (!removed) break
      this.totalBytes -= removed.payloadBytes
    }
  }

  snapshot(filter: AcpLogFilter = {}): AcpLogEntry[] {
    const needle = filter.contains?.toLowerCase()
    return this.entries.filter((entry) => {
      if (filter.direction && entry.direction !== filter.direction) return false
      if (filter.kind && entry.kind !== filter.kind) return false
      if (filter.method && entry.method !== filter.method) return false
      if (needle && !entry.payloadText.toLowerCase().includes(needle)) return false
      return true
    })
  }

  clear(): void {
    this.entries.length = 0
    this.totalBytes = 0
  }

  get usage(): { entries: number; bytes: number; maxEntries: number; maxBytes: number } {
    return { entries: this.entries.length, bytes: this.totalBytes, maxEntries: this.maxEntries, maxBytes: this.maxBytes }
  }
}
