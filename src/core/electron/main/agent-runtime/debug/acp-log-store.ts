/**
 * ACP 通信日志环形缓冲（docs/reference/agent-runtime-architecture.md §5.5 / §12）。
 *
 * 上限与 Zed 同量级：默认 2000 条，并加字节上限；写入前统一脱敏，
 * 调试面板只读，原始日志仅显式开启（本模块不提供绕过脱敏的入口）。
 */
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
}

const MAX_ENTRIES = 2000
const MAX_BYTES = 8 * 1024 * 1024
/** 单条字符串上限：超出截断，避免一次工具输出把缓冲撑爆 */
export const MAX_LOG_STRING = 8000

const SECRET_KEY = /^(authorization|proxy[-_]?authorization|api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|token|secret|client[-_]?secret|password|passwd)$/i
const FILE_CONTENT_METHOD = /^fs\/(?:read|write)_text_file$/
const REDACTED = '[redacted]'

function redactString(value: string, key: string | undefined, method: string | undefined): { text: string; redacted: boolean } {
  if (key && SECRET_KEY.test(key)) return { text: REDACTED, redacted: true }
  if (key === 'content' && method && FILE_CONTENT_METHOD.test(method)) {
    return { text: `[redacted file content: ${value.length} chars]`, redacted: true }
  }
  if (value.length > MAX_LOG_STRING) {
    return { text: `${value.slice(0, MAX_LOG_STRING)}…[truncated ${value.length - MAX_LOG_STRING} chars]`, redacted: false }
  }
  return { text: value, redacted: false }
}

function redactValue(value: unknown, method: string | undefined, seen: WeakSet<object>, state: { redacted: boolean }): unknown {
  if (typeof value === 'string') {
    const result = redactString(value, undefined, method)
    if (result.redacted) state.redacted = true
    return result.text
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => redactValue(item, method, seen, state))
  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) {
        state.redacted = true
        result[key] = REDACTED
        continue
      }
      if (key === 'content' && typeof item === 'string' && method && FILE_CONTENT_METHOD.test(method)) {
        state.redacted = true
        result[key] = `[redacted file content: ${item.length} chars]`
        continue
      }
      result[key] = redactValue(item, method, seen, state)
    }
    return result
  }
  return String(value)
}

/** 递归脱敏：秘密字段与文件正文在进入缓冲前就被替换。 */
export function redactAcpLogPayload(payload: unknown, method?: string): { value: unknown; redacted: boolean } {
  const state = { redacted: false }
  const value = redactValue(payload, method, new WeakSet(), state)
  return { value, redacted: state.redacted }
}

function byteLength(text: string): number {
  let bytes = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}

export class AcpLogStore {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly now: () => number
  private readonly entries: AcpLogEntry[] = []
  private totalBytes = 0
  private nextSeq = 1

  constructor(options: AcpLogStoreOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? MAX_ENTRIES))
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? MAX_BYTES))
    this.now = options.now ?? (() => Date.now())
  }

  append(input: AcpLogInput): AcpLogEntry {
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
