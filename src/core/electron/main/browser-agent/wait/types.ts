import type { BrowserPageExecutionState } from '../../../../shared/browserAgent/types'

/** 等待目标：ref 需要 snapshotId；selector 走 Playwright CSS（穿透 open Shadow DOM）；xpath 走 Playwright XPath。 */
export interface WaitTarget {
  ref?: string
  selector?: string
  xpath?: string
  role?: string
  name?: string
  label?: string
  placeholder?: string
  text?: string
  exact?: boolean
  frame?: Array<{ selector?: string; name?: string; url?: string }>
}

export type WaitElementState = 'attached' | 'detached' | 'visible' | 'hidden' | 'enabled' | 'disabled'

export type WaitCondition =
  | { type: 'element'; target: WaitTarget; state: WaitElementState }
  | { type: 'text'; target?: WaitTarget; match: 'contains' | 'notContains' | 'equals'; value: string }
  | { type: 'textLength'; target?: WaitTarget; greaterThan?: number; lessThan?: number }
  | { type: 'textStable'; target?: WaitTarget; stableMs?: number; requireActivity?: boolean; startTimeoutMs?: number }
  | { type: 'domQuiet'; target?: WaitTarget; quietMs?: number }
  | { type: 'networkQuiet'; quietMs?: number; includeTypes?: Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'> }
  | { type: 'websocketQuiet'; quietMs?: number }
  | { type: 'url'; match: 'changed' | 'contains' | 'equals' | 'glob'; value?: string }
  | { type: 'loadState'; state: 'load' | 'domcontentloaded' | 'networkidle' }
  | { type: 'response'; url?: string; method?: string; status?: { min?: number; max?: number }; lookbackMs?: number }
  | { type: 'download'; filenamePattern?: string }
  | { type: 'popup'; urlPattern?: string }

export type WaitMatch = 'all' | 'any'

export interface BrowserWaitInput {
  conditions: WaitCondition[]
  match: WaitMatch
  timeoutMs: number
  includeTail: boolean
  snapshotId?: string
  actionId?: string
  tabId?: string
}

/** 未满足原因：固定短字符串，模型与 UI 可稳定识别。 */
export type UnmatchedReason = 'no_activity' | 'ref_lost' | 'not_found' | 'not_visible' | 'not_enabled' | 'quiet_not_reached' | 'no_response' | 'download_too_large' | 'download_failed' | 'download_denied' | 'popup_suppressed' | 'popup_url_mismatch' | 'navigated' | 'page_hidden'

export type WaitStatus = 'satisfied' | 'timeout' | 'condition_unreachable' | 'aborted' | 'page_closed'

export interface TrackedResponse {
  seq: number
  url: string
  method: string
  status: number
  contentType?: string
  responseReceivedAt: number
  finishedAt?: number
}

export interface PopupAttempt {
  status: 'created' | 'suppressed'
  openerTabId: string
  scopeId: string
  tabId?: string
  url?: string
  reason?: 'scope_limit'
  seq: number
  at: number
}

export interface TrackedDownload {
  seq: number
  tabId: string
  owner: 'user' | 'agent'
  filename: string
  path?: string
  state: 'completed' | 'cancelled' | 'interrupted' | 'denied'
  reason?: 'too_large' | 'user_denied' | 'failed'
  bytes: number
  at: number
}

export interface BrowserActionMarker {
  actionId: string
  tabId: string
  createdAt: number
  urlBefore: string
  bodyTextBaseline: string
  textBaselines: Record<string, string>
  responseSeq: number
  popupAttemptSeq: number
  downloadSeq: number
}

export interface WaitActivitySnapshot {
  domVersion: number
  lastDomChangeAt: number | null
  networkPending: number
  lastNetworkActivityAt: number | null
  excludedPersistentCount: number
  websocketOpenCount: number
  lastWebsocketFrameAt: number | null
  responses: TrackedResponse[]
  downloads: TrackedDownload[]
  popups: PopupAttempt[]
  bufferSince: number
  pageClosed: boolean
  documentEpoch: number
}

export interface WaitActivityProvider {
  snapshot(includeTypes?: Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'>): WaitActivitySnapshot
  onActivity(listener: () => void): () => void
}

/** 条件评估只依赖这层抽象：真实 Page 由适配器提供，单测可注入假页面。 */
export interface WaitPage {
  isClosed(): boolean
  url(): string
  title(): Promise<string>
  visibility(): Promise<'visible' | 'hidden' | 'prerender'>
  viewport(): Promise<{ width: number; height: number; dpr?: number; outerWidth?: number; outerHeight?: number } | null>
  readyState(): Promise<'loading' | 'interactive' | 'complete'>
  readText(target?: WaitTarget): Promise<{ exists: boolean; text: string } | null>
  elementState(target: WaitTarget, state: WaitElementState): Promise<{ matched: boolean; reason?: UnmatchedReason; detail?: string }>
}

export interface BrowserWaitObserved {
  url?: string
  title?: string
  pageVisibility?: 'visible' | 'hidden' | 'prerender'
  viewport?: { width: number; height: number; dpr?: number; outerWidth?: number; outerHeight?: number }
  text?: { changed: boolean; length: number; stableForMs: number; tail?: string }
  dom?: { quietForMs: number }
  network?: { pendingCount: number; quietForMs: number; excludedPersistentCount: number }
  websocket?: { openCount: number; quietForMs: number }
  response?: { url: string; method: string; status: number; matchedBeforeWait: boolean }
  download?: { filename: string; path?: string; state: TrackedDownload['state'] }
  popup?: { tabId: string; url: string; title: string }
  suspended?: boolean
  pageExecutionState?: BrowserPageExecutionState
}

export interface BrowserWaitResult {
  status: WaitStatus
  settled: boolean
  elapsedMs: number
  matched: string[]
  unmatched: string[]
  finishReason?: 'deadline' | 'condition_unreachable' | 'aborted' | 'page_closed'
  observed: BrowserWaitObserved
}
