/**
 * Agent Runtime 脱敏工具（docs/reference/agent-runtime-architecture.md §8.2 / §13.5）。
 *
 * 口径（D6）：脱敏在进入持久化之前完成，只替换秘密键值与 URL 查询参数里的 token 类值；
 * 普通正文（文件内容 / 终端输出）不整体隐藏，避免回放不可用。文件正文整体隐藏只留给
 * 调试面板的显式二次开启（redactFileContent: true）。
 *
 * 性能：这里只做键值匹配与查询串替换，不对全文做正则扫描；事件存储先截断再脱敏。
 * 纯函数、无副作用、不依赖 Node API，桌面 main 与手机端共用。
 */

export const REDACTED = '[redacted]'

/** 秘密键名：大小写不敏感，连字符 / 下划线两种写法都算命中。 */
const SECRET_KEY = /^(authorization|proxy[-_]?authorization|api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|token|secret|client[-_]?secret|password|passwd)$/i

/** URL 查询参数里需要脱敏的键名（常见 token 类参数，含签名）。 */
const URL_SECRET_KEY = /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|token|api[-_]?key|apikey|key|secret|client[-_]?secret|password|passwd|signature|sig)$/i

/** 只有这两个方法才把 content 当文件正文看待。 */
const FILE_CONTENT_METHOD = /^fs\/(?:read|write)_text_file$/

export interface RedactAgentPayloadOptions {
  /** 仅当 method 命中 fs read/write_text_file 时隐藏 content 正文；默认 false（D6） */
  redactFileContent?: boolean
  /** JSON-RPC / ACP 方法名 */
  method?: string
}

export interface RedactAgentPayloadResult {
  value: unknown
  redacted: boolean
}

interface RedactState {
  redacted: boolean
}

/** UTF-8 字节数；不依赖 Buffer / TextEncoder，shared 层两端通用。 */
export function byteLength(text: string): number {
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

const QUERY_DELIMITERS = new Set([0x26 /* & */, 0x23 /* # */, 0x3f /* ? */, 0x20, 0x09, 0x0a, 0x0d, 0x22 /* " */, 0x27 /* ' */])

/**
 * 只替换查询参数里的 token 类值，保留其余文本。
 * 线性扫描 `?` / `&` 起始的参数段，键名过长或不像参数时直接跳过，不做全文正则。
 */
function redactQueryParams(text: string): { text: string; redacted: boolean } {
  let output = ''
  let cursor = 0
  let redacted = false
  let index = 0
  while (index < text.length) {
    const code = text.charCodeAt(index)
    if (code !== 0x3f /* ? */ && code !== 0x26 /* & */) {
      index += 1
      continue
    }
    let keyEnd = index + 1
    while (keyEnd < text.length && keyEnd - index <= 64) {
      const keyCode = text.charCodeAt(keyEnd)
      if (keyCode === 0x3d /* = */ || QUERY_DELIMITERS.has(keyCode)) break
      keyEnd += 1
    }
    if (keyEnd >= text.length || text.charCodeAt(keyEnd) !== 0x3d) {
      index += 1
      continue
    }
    const key = text.slice(index + 1, keyEnd)
    if (!URL_SECRET_KEY.test(key)) {
      index = keyEnd + 1
      continue
    }
    let valueEnd = keyEnd + 1
    while (valueEnd < text.length && !QUERY_DELIMITERS.has(text.charCodeAt(valueEnd))) valueEnd += 1
    output += `${text.slice(cursor, keyEnd + 1)}${REDACTED}`
    cursor = valueEnd
    index = valueEnd
    redacted = true
  }
  if (!redacted) return { text, redacted: false }
  output += text.slice(cursor)
  return { text: output, redacted: true }
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function shouldHideFileContent(options: RedactAgentPayloadOptions): boolean {
  if (options.redactFileContent !== true) return false
  const method = options.method
  return typeof method === 'string' && FILE_CONTENT_METHOD.test(method)
}

function redactStringValue(value: string, state: RedactState): string {
  if (!value) return value
  if (!value.includes('?') && !value.includes('&')) return value
  const result = redactQueryParams(value)
  if (result.redacted) state.redacted = true
  return result.text
}

function redactValue(value: unknown, hideFileContent: boolean, seen: WeakSet<object>, state: RedactState): unknown {
  if (typeof value === 'string') return redactStringValue(value, state)
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    return value.map((item) => redactValue(item, hideFileContent, seen, state))
  }
  if (typeof value === 'object') {
    if (!isPlainObject(value)) return value
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    const record = value as Record<string, unknown>
    // MCP headers 是 {name, value} 对：Authorization 一类的值不在键名上，按 name 识别。
    const secretHeader = typeof record.name === 'string' && SECRET_KEY.test(record.name)
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(record)) {
      if (SECRET_KEY.test(key) || (key === 'value' && secretHeader)) {
        state.redacted = true
        result[key] = REDACTED
        continue
      }
      if (hideFileContent && key === 'content' && typeof item === 'string') {
        state.redacted = true
        result[key] = `[redacted file content: ${item.length} chars]`
        continue
      }
      result[key] = redactValue(item, hideFileContent, seen, state)
    }
    return result
  }
  // undefined / 函数 / Symbol 不参与 JSON 序列化：保持 undefined 让序列化自然丢弃，
  // 其余非常规值退化成字符串，避免 JSON.stringify 直接抛错。
  if (value === undefined) return undefined
  return String(value)
}

/**
 * 递归脱敏：
 * - 键名命中 secret → `[redacted]`；
 * - 字符串里的 URL 查询参数 token 类值 → `[redacted]`；
 * - 循环引用 → `'[circular]'`；
 * - 默认不隐藏 content 正文，只有 redactFileContent=true 且方法为 fs read/write_text_file 时才隐藏。
 */
export function redactAgentPayload(payload: unknown, options: RedactAgentPayloadOptions = {}): RedactAgentPayloadResult {
  const state: RedactState = { redacted: false }
  const value = redactValue(payload, shouldHideFileContent(options), new WeakSet(), state)
  return { value, redacted: state.redacted }
}
