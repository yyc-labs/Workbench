import { NO_RESPONSE_GRACE_MS, STREAM_GRACE_MS } from './constants'
import type { PopupAttempt, TrackedDownload, TrackedResponse, WaitActivitySnapshot } from './types'

const RESPONSE_BUFFER_SIZE = 50
const RESPONSE_TTL_MS = 10_000
const EVENT_BUFFER_SIZE = 30
const DEFAULT_NETWORK_TYPES = new Set(['document', 'xhr', 'fetch'])

interface PendingRequest {
  seq: number
  url: string
  method: string
  resourceType: string
  startedAt: number
  responseReceivedAt?: number
  contentType?: string
  persistent: boolean
  finishedAt?: number
}

/**
 * 纯状态缓冲：请求/响应/WebSocket/下载/弹窗尝试/DOM 版本。
 * 不依赖 Electron 或 Playwright，可单独单测；事件绑定在 PageActivityTracker。
 */
export class PageActivityState {
  domVersion = 0
  lastDomChangeAt: number | null = null
  documentEpoch = 0
  pageClosed = false
  readonly bufferSince: number

  private readonly now: () => number
  private readonly streamGraceMs: number
  private readonly noResponseGraceMs: number
  private pending = new Map<number, PendingRequest>()
  private nextSeq = 1
  private lastNetworkActivityAt: number | null = null
  private responses: TrackedResponse[] = []
  private downloads: TrackedDownload[] = []
  private popups: PopupAttempt[] = []
  private websocketOpenCount = 0
  private lastWebsocketFrameAt: number | null = null

  constructor(options: { now?: () => number; streamGraceMs?: number; noResponseGraceMs?: number } = {}) {
    this.now = options.now ?? (() => Date.now())
    this.streamGraceMs = options.streamGraceMs ?? STREAM_GRACE_MS
    this.noResponseGraceMs = options.noResponseGraceMs ?? NO_RESPONSE_GRACE_MS
    this.bufferSince = this.now()
  }

  beginRequest(input: { url: string; method: string; resourceType: string; at?: number }): number {
    const seq = this.nextSeq++
    const at = input.at ?? this.now()
    this.pending.set(seq, { seq, url: input.url, method: input.method, resourceType: input.resourceType, startedAt: at, persistent: false })
    this.lastNetworkActivityAt = at
    return seq
  }

  noteResponse(seq: number, input: { status: number; contentType?: string; at?: number }): void {
    const at = input.at ?? this.now()
    const pending = this.pending.get(seq)
    const contentType = input.contentType?.toLowerCase()
    if (pending) {
      pending.responseReceivedAt = at
      pending.contentType = contentType
      if (pending.resourceType === 'eventsource' || contentType?.includes('text/event-stream')) pending.persistent = true
    }
    this.responses.push({ seq, url: pending?.url ?? '', method: pending?.method ?? 'GET', status: input.status, ...(contentType ? { contentType } : {}), responseReceivedAt: at })
    this.pruneResponses(at)
    this.lastNetworkActivityAt = at
  }

  finishRequest(seq: number, input: { at?: number } = {}): void {
    const at = input.at ?? this.now()
    const pending = this.pending.get(seq)
    if (pending) pending.finishedAt = at
    const latest = this.responses.find((item) => item.seq === seq && item.finishedAt === undefined)
    if (latest) latest.finishedAt = at
    this.lastNetworkActivityAt = at
  }

  noteDomChange(input: { version?: number; at?: number } = {}): void {
    const at = input.at ?? this.now()
    this.domVersion = typeof input.version === 'number' && Number.isFinite(input.version) ? input.version : this.domVersion + 1
    this.lastDomChangeAt = at
  }

  noteNavigation(): void {
    this.documentEpoch += 1
    this.domVersion = 0
    this.lastDomChangeAt = null
  }

  noteWebSocketOpen(): void {
    this.websocketOpenCount += 1
  }

  noteWebSocketFrame(): void {
    this.lastWebsocketFrameAt = this.now()
  }

  noteWebSocketClose(): void {
    this.websocketOpenCount = Math.max(0, this.websocketOpenCount - 1)
  }

  noteDownload(download: TrackedDownload): void {
    this.downloads.push(download)
    if (this.downloads.length > EVENT_BUFFER_SIZE) this.downloads.shift()
  }

  notePopup(popup: PopupAttempt): void {
    this.popups.push(popup)
    if (this.popups.length > EVENT_BUFFER_SIZE) this.popups.shift()
  }

  noteClosed(): void {
    this.pageClosed = true
  }

  nextSequence(): number {
    const seq = this.nextSeq
    this.nextSeq += 1
    return seq
  }

  latestDownloadSeq(): number {
    return this.downloads[this.downloads.length - 1]?.seq ?? 0
  }

  latestPopupSeq(): number {
    return this.popups[this.popups.length - 1]?.seq ?? 0
  }

  latestResponseSeq(): number {
    return this.responses[this.responses.length - 1]?.seq ?? 0
  }

  /** response.request() 偶尔不是同一个实例：按 URL + method 兜底找在途序号。 */
  findPendingSeq(url: string, method: string): number | undefined {
    for (const [seq, request] of this.pending) {
      if (request.finishedAt !== undefined) continue
      if (request.url !== url) continue
      if (request.method.toUpperCase() !== method.toUpperCase()) continue
      return seq
    }
    return undefined
  }

  /** 当前在途请求：排除流式/SSE 等持久连接，并给出被排除的数量。 */
  private pendingStats(includeTypes: Set<string> | null): { pending: number; excluded: number } {
    const now = this.now()
    let pendingCount = 0
    let excluded = 0
    for (const request of this.pending.values()) {
      if (request.finishedAt !== undefined) continue
      // 完全没拿到响应、且已经等了很久：埋点/长轮询/先连接后不回的请求会永远 pending，
      // 不排除掉的话 networkQuiet 在这类页面上永远等不到（条件永远「不静」）。
      if (!request.persistent && request.responseReceivedAt === undefined && now - request.startedAt > this.noResponseGraceMs) {
        excluded += 1
        continue
      }
      if (!request.persistent && request.responseReceivedAt !== undefined && (request.resourceType === 'xhr' || request.resourceType === 'fetch') && now - request.responseReceivedAt > this.streamGraceMs) {
        excluded += 1
        continue
      }
      if (request.persistent) {
        excluded += 1
        continue
      }
      if (includeTypes && !includeTypes.has(request.resourceType)) continue
      pendingCount += 1
    }
    return { pending: pendingCount, excluded }
  }

  snapshot(includeTypes?: Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'>): WaitActivitySnapshot {
    const types = includeTypes && includeTypes.length > 0 ? new Set(includeTypes) : DEFAULT_NETWORK_TYPES
    const { pending, excluded } = this.pendingStats(types)
    return {
      domVersion: this.domVersion,
      lastDomChangeAt: this.lastDomChangeAt,
      networkPending: pending,
      lastNetworkActivityAt: this.lastNetworkActivityAt,
      excludedPersistentCount: excluded,
      websocketOpenCount: this.websocketOpenCount,
      lastWebsocketFrameAt: this.lastWebsocketFrameAt,
      responses: this.responses.slice(),
      downloads: this.downloads.slice(),
      popups: this.popups.slice(),
      bufferSince: this.bufferSince,
      pageClosed: this.pageClosed,
      documentEpoch: this.documentEpoch,
    }
  }

  private pruneResponses(now: number): void {
    while (this.responses.length > RESPONSE_BUFFER_SIZE) this.responses.shift()
    while (this.responses.length > 0 && now - this.responses[0].responseReceivedAt > RESPONSE_TTL_MS) this.responses.shift()
  }
}

/** 事件源抽象：真实实现是 Playwright Page；测试可传轻量假对象。 */
export interface TrackablePage {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  evaluate<R>(script: () => R): Promise<R>
  exposeFunction?(name: string, fn: (...args: unknown[]) => unknown): Promise<unknown>
  isClosed?(): boolean
  url?(): string
}

interface PlaywrightRequest {
  url(): string
  method(): string
  resourceType(): string
}

interface PlaywrightResponse {
  request(): PlaywrightRequest
  status(): number
  headers(): Record<string, string>
}

interface PlaywrightFrame {
  parentFrame?(): unknown
}

interface PlaywrightWebSocket {
  url(): string
  on(event: 'framesent' | 'framereceived' | 'close', listener: (...args: unknown[]) => void): unknown
}

const DOM_ACTIVITY_BINDING = '__wbDomActivityBinding'

function installDomObserverScript(): { installed: boolean; version: number; lastChangeAt: number } {
  const globalRecord = globalThis as unknown as { __wbDomActivity?: { version: number; lastChangeAt: number; installed: boolean; observer?: MutationObserver } }
  if (!globalRecord.__wbDomActivity) {
    const activity = { version: 0, lastChangeAt: Date.now(), installed: false }
    globalRecord.__wbDomActivity = activity
    const target = document.documentElement
    const report = (globalThis as unknown as { __wbDomActivityBinding?: (payload: { version: number; lastChangeAt: number }) => void }).__wbDomActivityBinding
    if (target && typeof MutationObserver !== 'undefined') {
      let pending: ReturnType<typeof setTimeout> | null = null
      const observer = new MutationObserver(() => {
        activity.version += 1
        activity.lastChangeAt = Date.now()
        if (!report) return
        if (pending) return
        pending = setTimeout(() => {
          pending = null
          report({ version: activity.version, lastChangeAt: activity.lastChangeAt })
        }, 100)
      })
      observer.observe(target, { childList: true, characterData: true, subtree: true })
      activity.installed = true
    }
  }
  const activity = globalRecord.__wbDomActivity
  return { installed: activity.installed, version: activity.version, lastChangeAt: activity.lastChangeAt }
}

/**
 * 每 Page 一套分享监听器：请求、响应、WebSocket、导航、DOM 变更、关闭。
 * 多个等待以订阅者身份加入/退出，互不清理对方探针。
 */
export class PageActivityTracker {
  readonly state: PageActivityState
  private readonly page: TrackablePage
  private readonly listeners = new Set<() => void>()
  private readonly bound = new WeakMap<object, number>()
  private domBindingReady = false
  private observerReady = false
  private disposed = false

  constructor(page: TrackablePage, options: { state?: PageActivityState } = {}) {
    this.page = page
    this.state = options.state ?? new PageActivityState()
  }

  /** 页面创建后、首次导航前调用；事件从此刻起持续缓冲。 */
  async attach(): Promise<void> {
    if (this.disposed) return
    const page = this.page
    try {
      await page.exposeFunction?.(DOM_ACTIVITY_BINDING, (payload: unknown) => {
        const record = payload && typeof payload === 'object' ? (payload as { version?: number; lastChangeAt?: number }) : {}
        this.state.noteDomChange({ version: record.version, at: record.lastChangeAt })
        this.notify()
      })
      this.domBindingReady = true
    } catch {
      // 绑定已存在或页面尚不可注入：退化为 tick 读取 observer 值。
    }
    await this.ensureDomObserver()
    page.on('request', (request) => {
      const req = request as PlaywrightRequest
      const seq = this.state.beginRequest({ url: req.url(), method: req.method(), resourceType: req.resourceType() })
      this.bound.set(request as object, seq)
    })
    page.on('response', (response) => {
      const res = response as PlaywrightResponse
      const request = res.request()
      const seq = this.bound.get(request as object) ?? this.state.findPendingSeq(request.url(), request.method())
      if (seq === undefined) return
      const contentType = res.headers()['content-type']
      this.state.noteResponse(seq, { status: res.status(), ...(contentType ? { contentType } : {}) })
      this.notify()
    })
    page.on('requestfinished', (request) => {
      const req = request as PlaywrightRequest
      const seq = this.bound.get(request as object) ?? this.state.findPendingSeq(req.url(), req.method())
      if (seq !== undefined) this.state.finishRequest(seq)
      this.notify()
    })
    page.on('requestfailed', (request) => {
      const req = request as PlaywrightRequest
      const seq = this.bound.get(request as object) ?? this.state.findPendingSeq(req.url(), req.method())
      if (seq !== undefined) this.state.finishRequest(seq)
      this.notify()
    })
    page.on('websocket', (socket) => {
      const ws = socket as PlaywrightWebSocket
      this.state.noteWebSocketOpen()
      this.notify()
      ws.on('framesent', () => {
        this.state.noteWebSocketFrame()
        this.notify()
      })
      ws.on('framereceived', () => {
        this.state.noteWebSocketFrame()
        this.notify()
      })
      ws.on('close', () => {
        this.state.noteWebSocketClose()
        this.notify()
      })
    })
    page.on('framenavigated', (frame) => {
      const parent = (frame as PlaywrightFrame).parentFrame?.()
      if (parent) return
      this.state.noteNavigation()
      this.observerReady = false
      void this.ensureDomObserver()
      this.notify()
    })
    page.on('close', () => {
      this.state.noteClosed()
      this.notify()
    })
  }

  /** 观察文档副作用（不观察属性变化）；导航后重装。 */
  async ensureDomObserver(): Promise<void> {
    try {
      const result = await this.page.evaluate(installDomObserverScript)
      this.observerReady = result.installed
      if (!this.domBindingReady) {
        // 没有绑定（页面拒绝注入）：由 tick 拉到的最新版本视为一次活动。
        if (this.state.domVersion !== result.version) this.state.noteDomChange({ version: result.version, at: result.lastChangeAt })
      }
    } catch {
      // 页面尚未有文档 / 已关闭：下一 tick 重试。
      this.observerReady = false
    }
  }

  /** tick 时刷新 DOM 活动：绑定与 observer 都就绪时由页面推送；否则轮询/重装。 */
  async refresh(): Promise<void> {
    if (this.disposed) return
    if (this.domBindingReady && this.observerReady) return
    try {
      const result = await this.page.evaluate(installDomObserverScript)
      this.observerReady = result.installed
      if (!this.domBindingReady && this.state.domVersion !== result.version) {
        this.state.noteDomChange({ version: result.version, at: result.lastChangeAt })
        this.notify()
      }
    } catch {
      this.observerReady = false
    }
  }

  notePopup(attempt: Omit<PopupAttempt, 'seq' | 'at'>): void {
    this.state.notePopup({ ...attempt, seq: this.state.nextSequence(), at: Date.now() })
    this.notify()
  }

  noteDownload(download: Omit<TrackedDownload, 'seq' | 'at'>): void {
    this.state.noteDownload({ ...download, seq: this.state.nextSequence(), at: Date.now() })
    this.notify()
  }

  snapshot(includeTypes?: Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'>): WaitActivitySnapshot {
    return this.state.snapshot(includeTypes)
  }

  isPageClosed(): boolean {
    return this.disposed || this.state.pageClosed || this.page.isClosed?.() === true
  }

  onActivity(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.listeners.clear()
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // 订阅者异常不影响其它等待。
      }
    }
  }
}

/** 供 manager 使用的轻量 provider。 */
export function trackerActivityProvider(tracker: PageActivityTracker): { snapshot: (types?: Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'>) => WaitActivitySnapshot; onActivity: (listener: () => void) => () => void } {
  return {
    snapshot: (types) => tracker.snapshot(types),
    onActivity: (listener) => tracker.onActivity(listener),
  }
}
