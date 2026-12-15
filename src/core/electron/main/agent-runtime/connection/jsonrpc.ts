/**
 * ACP 连接使用的 JSON-RPC 2.0 对等层（docs/reference/agent-runtime-architecture.md §5.1 / §5.5）。
 *
 * 只处理按行分隔的帧：连接层负责把 stdout / stdin 切行，这里负责 id 管理、超时、
 * 取消、错误码透传与通信日志。传输实现可注入，测试用 fake transport。
 */
export interface JsonRpcErrorPayload {
  code: number
  message: string
  data?: unknown
}

export class JsonRpcError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'JsonRpcError'
    this.code = code
    this.data = data
  }
}

export const JSONRPC_PARSE_ERROR = -32700
export const JSONRPC_INVALID_REQUEST = -32600
export const JSONRPC_METHOD_NOT_FOUND = -32601
export const JSONRPC_INVALID_PARAMS = -32602
export const JSONRPC_INTERNAL_ERROR = -32603
export const JSONRPC_TIMEOUT = -32001
export const JSONRPC_CANCELLED = -32800

/** ACP 约定：取消请求用通知 `$/cancel_request`。 */
export const JSONRPC_CANCEL_METHOD = '$/cancel_request'

export interface JsonRpcLogEntry {
  direction: 'incoming' | 'outgoing'
  kind: 'request' | 'response' | 'notification' | 'error'
  method?: string
  requestId?: number | string
  payload: unknown
  errorCode?: number
  durationMs?: number
}

export interface JsonRpcPeerOptions {
  /** 发送一行（不含换行符）；连接层负责写入进程 stdin */
  send: (line: string) => void
  /** Agent → Workbench 的请求（fs / terminal / permission 等）；未注册时返回 MethodNotFound */
  onRequest?: (method: string, params: unknown, requestId: number | string) => Promise<unknown> | unknown
  onNotification?: (method: string, params: unknown) => void
  onProtocolError?: (error: Error, raw: string) => void
  onLog?: (entry: JsonRpcLogEntry) => void
  /** 单请求默认超时；0 表示不超时 */
  requestTimeoutMs?: number
  now?: () => number
}

export interface JsonRpcRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
  /** 请求帧写出前回调：调用方可记下 id，之后用 `cancel` 静默收尾 */
  onId?: (id: number | string) => void
}

interface PendingRequest {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  startedAt: number
  cleanup?: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidId(value: unknown): value is number | string {
  return typeof value === 'number' || (typeof value === 'string' && value.length > 0)
}

export class JsonRpcPeer {
  private readonly options: JsonRpcPeerOptions
  private readonly pending = new Map<number | string, PendingRequest>()
  private nextId = 1
  private disposed = false
  private readonly now: () => number

  constructor(options: JsonRpcPeerOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
  }

  get pendingCount(): number {
    return this.pending.size
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  private log(entry: JsonRpcLogEntry): void {
    try {
      this.options.onLog?.(entry)
    } catch {
      /* 日志失败不能破坏协议路径 */
    }
  }

  private write(message: Record<string, unknown>): void {
    if (this.disposed) return
    const line = JSON.stringify(message)
    try {
      this.options.send(line)
    } catch (error) {
      this.options.onProtocolError?.(error instanceof Error ? error : new Error(String(error)), line)
    }
  }

  request(method: string, params?: unknown, options: JsonRpcRequestOptions = {}): Promise<unknown> {
    if (this.disposed) return Promise.reject(new JsonRpcError(JSONRPC_CANCELLED, 'JSON-RPC peer is disposed'))
    const id = this.nextId
    this.nextId += 1
    const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs ?? 0
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = { method, resolve, reject, timer: null, startedAt: this.now() }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return
          entry.cleanup?.()
          this.log({ direction: 'incoming', kind: 'error', method, requestId: id, payload: { code: JSONRPC_TIMEOUT }, errorCode: JSONRPC_TIMEOUT })
          reject(new JsonRpcError(JSONRPC_TIMEOUT, `Request timed out: ${method}`))
        }, timeoutMs)
      }
      if (options.signal) {
        const onAbort = (): void => {
          if (!this.pending.delete(id)) return
          entry.cleanup?.()
          this.write({ jsonrpc: '2.0', method: JSONRPC_CANCEL_METHOD, params: { requestId: id } })
          reject(new JsonRpcError(JSONRPC_CANCELLED, `Request cancelled: ${method}`))
        }
        if (options.signal.aborted) {
          onAbort()
          return
        }
        options.signal.addEventListener('abort', onAbort, { once: true })
        entry.cleanup = () => options.signal?.removeEventListener('abort', onAbort)
      }
      this.pending.set(id, entry)
      options.onId?.(id)
      const payload = params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params }
      this.log({ direction: 'outgoing', kind: 'request', method, requestId: id, payload })
      this.write(payload)
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.disposed) return
    const payload = params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }
    this.log({ direction: 'outgoing', kind: 'notification', method, payload })
    this.write(payload)
  }

  /**
   * 主动取消一个已发出的请求；本地立即拒绝，迟到的响应会被忽略。
   * `notify: false` 只清本地挂起态、不向 Agent 发 `$/cancel_request`（用于对端已经收尾的场景）。
   */
  cancel(id: number | string, reason?: string, options: { notify?: boolean } = {}): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    entry.cleanup?.()
    if (entry.timer) clearTimeout(entry.timer)
    if (options.notify !== false) this.write({ jsonrpc: '2.0', method: JSONRPC_CANCEL_METHOD, params: { requestId: id } })
    entry.reject(new JsonRpcError(JSONRPC_CANCELLED, reason ?? `Request cancelled: ${entry.method}`))
  }

  /** 处理一行输入；非法 JSON / 非法信封只上报协议错误，不抛出。 */
  handleLine(raw: string): void {
    if (this.disposed) return
    const line = raw.trim()
    if (!line) return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch (error) {
      this.options.onProtocolError?.(new Error(`Invalid JSON-RPC frame: ${error instanceof Error ? error.message : String(error)}`), line)
      this.log({ direction: 'incoming', kind: 'error', payload: { parseError: true, raw: line } })
      return
    }
    if (!isRecord(message)) {
      this.options.onProtocolError?.(new Error('Invalid JSON-RPC frame: not an object'), line)
      return
    }
    const id = message.id
    const method = message.method
    const hasResult = 'result' in message
    const hasError = 'error' in message
    if (typeof method === 'string' && isValidId(id)) {
      this.handleIncomingRequest(id, method, message.params, message)
      return
    }
    if (isValidId(id) && (hasResult || hasError)) {
      this.handleResponse(id, message)
      return
    }
    if (typeof method === 'string') {
      this.log({ direction: 'incoming', kind: 'notification', method, payload: message })
      try {
        this.options.onNotification?.(method, message.params)
      } catch (error) {
        this.options.onProtocolError?.(error instanceof Error ? error : new Error(String(error)), line)
      }
      return
    }
    this.options.onProtocolError?.(new Error('Invalid JSON-RPC frame: unrecognized shape'), line)
  }

  private handleResponse(id: number | string, message: Record<string, unknown>): void {
    const entry = this.pending.get(id)
    if (!entry) {
      this.log({ direction: 'incoming', kind: 'response', requestId: id, payload: message })
      return
    }
    this.pending.delete(id)
    entry.cleanup?.()
    if (entry.timer) clearTimeout(entry.timer)
    const durationMs = Math.max(0, this.now() - entry.startedAt)
    if (message.error !== undefined) {
      const error = isRecord(message.error) ? message.error : {}
      const code = typeof error.code === 'number' ? error.code : JSONRPC_INTERNAL_ERROR
      const text = typeof error.message === 'string' ? error.message : 'JSON-RPC request failed'
      this.log({ direction: 'incoming', kind: 'error', method: entry.method, requestId: id, payload: message, errorCode: code, durationMs })
      entry.reject(new JsonRpcError(code, text, error.data))
      return
    }
    this.log({ direction: 'incoming', kind: 'response', method: entry.method, requestId: id, payload: message, durationMs })
    entry.resolve(message.result)
  }

  private handleIncomingRequest(id: number | string, method: string, params: unknown, message: Record<string, unknown>): void {
    this.log({ direction: 'incoming', kind: 'request', method, requestId: id, payload: message })
    const handler = this.options.onRequest
    if (!handler) {
      this.respondError(id, JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`, undefined, method)
      return
    }
    Promise.resolve()
      .then(() => handler(method, params, id))
      .then(
        (result) => this.respondResult(id, result, method),
        (error) => {
          if (error instanceof JsonRpcError) {
            this.respondError(id, error.code, error.message, error.data, method)
            return
          }
          const text = error instanceof Error ? error.message : String(error)
          this.respondError(id, JSONRPC_INTERNAL_ERROR, text || 'Internal error', undefined, method)
        },
      )
  }

  respondResult(id: number | string, result: unknown, method?: string): void {
    const payload = { jsonrpc: '2.0', id, result: result ?? null }
    this.log({ direction: 'outgoing', kind: 'response', method, requestId: id, payload })
    this.write(payload)
  }

  respondError(id: number | string, code: number, message: string, data?: unknown, method?: string): void {
    const error: JsonRpcErrorPayload = { code, message }
    if (data !== undefined) error.data = data
    const payload = { jsonrpc: '2.0', id, error }
    this.log({ direction: 'outgoing', kind: 'error', method, requestId: id, payload, errorCode: code })
    this.write(payload)
  }

  /** 连接关闭：拒绝全部未完成请求，后续发送与接收全部忽略。 */
  dispose(reason = 'JSON-RPC peer disposed'): void {
    if (this.disposed) return
    this.disposed = true
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.cleanup?.()
      entry.reject(new JsonRpcError(JSONRPC_CANCELLED, reason))
      this.pending.delete(id)
    }
  }
}
