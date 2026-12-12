/** 本地 Agent 浏览器能力：接管应用内嵌 WebContentsView（与用户面板共用会话）。 */

export type LocalAgentBrowserScreenshotFormat = 'jpeg' | 'png'

/** Agent 运行视口：属于运行环境，不跟随主窗口或面板尺寸。 */
export interface BrowserRuntimeViewport {
  width: number
  height: number
  deviceScaleFactor: number
}

export const DEFAULT_BROWSER_RUNTIME_VIEWPORT: BrowserRuntimeViewport = { width: 1280, height: 800, deviceScaleFactor: 1 }
export const MIN_BROWSER_RUNTIME_VIEWPORT_WIDTH = 800
export const MIN_BROWSER_RUNTIME_VIEWPORT_HEIGHT = 600
export const MAX_BROWSER_RUNTIME_VIEWPORT_WIDTH = 2560
export const MAX_BROWSER_RUNTIME_VIEWPORT_HEIGHT = 1600

/** origin 作用域的持久站点样式：跨标签、跨重启生效。 */
export interface BrowserContentStyle {
  id: string
  origin: string
  css: string
  description?: string
  createdAt: number
}

export const MAX_CONTENT_STYLE_BYTES = 64 * 1024
export const MAX_CONTENT_STYLES_PER_ORIGIN = 5
export const MAX_CONTENT_STYLE_ORIGINS = 200
export const MAX_CONTENT_STYLES_TOTAL_BYTES = 2 * 1024 * 1024

export type BrowserPageExecutionState = 'idle' | 'running' | 'timed_out_still_running' | 'unresponsive'

/** 下载配额（面板与 Agent 服务共用）。 */
export const BROWSER_DOWNLOAD_MAX_BYTES = 256 * 1024 * 1024
export const BROWSER_DOWNLOAD_RUN_BUDGET_BYTES = 512 * 1024 * 1024
export const BROWSER_DOWNLOAD_THREAD_BUDGET_BYTES = 1024 * 1024 * 1024
export const BROWSER_DOWNLOAD_MAX_CONCURRENT = 2

/** 单个 Agent 标签的运行时健康摘要（工具结果与标签列表共用）。 */
export interface LocalAgentBrowserTabHealth {
  viewportWidth: number
  viewportHeight: number
  documentVisibility: 'visible' | 'hidden' | 'prerender'
  pageClosed: boolean
  hostAvailable: boolean
  hostMode: 'offscreen' | 'hidden'
  throttlingEnabled: boolean
  pageExecutionState: BrowserPageExecutionState
  occluded?: boolean
}

export interface LocalAgentBrowserConfig {
  /** 总开关：关闭时工具定义不下发给模型。 */
  enabled: boolean
  /** 允许访问的来源；为空表示不限制（blockedOrigins 始终优先）。 */
  allowedOrigins: string[]
  blockedOrigins: string[]
  /** 跨 scope 批准时「记住此站点（全局）」的来源集合：同源标签不再询问。 */
  approvedOrigins: string[]
  /** 每个会话标签页上限。 */
  maxTabsPerThread: number
  /** 会话无浏览器调用后关闭其标签页；0 表示不关闭。 */
  idleCloseMinutes: number
  screenshotFormat: LocalAgentBrowserScreenshotFormat
  screenshotQuality: number
  /** 受信模式：允许 browser_run 执行受限 Playwright JS（进程隔离 + Facade，不是硬沙箱）。 */
  trustedMode: boolean
  /** 页面脚本（browser_evaluate）开关：与 trustedMode 解耦，默认开启。 */
  pageScript: boolean
  /** 面板已打开时，Agent 的浏览器操作（含用户标签注入）自动把面板切到该标签；不会主动展开面板。默认开。 */
  autoFocusPanel: boolean
  /** Agent 页面固定运行视口；缺省 1280×800。 */
  runtimeViewport: BrowserRuntimeViewport
  /** origin 作用域的持久站点样式：只作用于 Agent 标签。 */
  contentStyles: BrowserContentStyle[]
}

export interface LocalAgentBrowserTabInfo {
  id: string
  owner: 'user' | 'agent'
  projectId?: string
  scopeId?: string
  threadId?: string
  title: string
  url: string
  active: boolean
  /** 该标签自己的运行视口（缺省用全局设置）；用户面板只缩放展示，不改布局。 */
  viewport?: BrowserRuntimeViewport
  health?: LocalAgentBrowserTabHealth
}

export interface LocalAgentBrowserStatus {
  enabled: boolean
  /** CDP 桥是否已连接到应用自身。 */
  connected: boolean
  trustedMode: boolean
  tabs: LocalAgentBrowserTabInfo[]
  /** 运行宿主是否可用（独立屏幕外窗口）。 */
  hostAvailable?: boolean
  /** 运行时宿主模式；Wayland 等平台降级为 hidden。 */
  hostMode?: 'offscreen' | 'hidden'
  runtimeViewport?: BrowserRuntimeViewport
}

export type LocalAgentBrowserErrorCode =
  | 'BROWSER_DISABLED'
  | 'CDP_UNAVAILABLE'
  | 'NO_ACTIVE_TAB'
  | 'TAB_NOT_FOUND'
  | 'TAB_ACCESS_DENIED'
  | 'INVALID_URL'
  | 'URL_BLOCKED'
  | 'NAVIGATION_FAILED'
  | 'NAVIGATION_TIMEOUT'
  | 'TARGET_NOT_FOUND'
  | 'SNAPSHOT_NOT_FOUND'
  | 'SNAPSHOT_SUPERSEDED'
  | 'SNAPSHOT_STALE'
  | 'STALE_REF'
  | 'REF_STALE'
  | 'ACTION_FAILED'
  | 'ACTION_TIMEOUT'
  | 'SCREENSHOT_FAILED'
  | 'SCREENSHOT_UNAVAILABLE_WHILE_COLLAPSED'
  | 'IMAGE_BUDGET_EXCEEDED'
  | 'EVAL_DISABLED'
  | 'DOWNLOAD_BLOCKED'
  | 'BROWSER_CRASHED'
  | 'CANCELLED'
  | 'PAGE_VIEWPORT_UNAVAILABLE'
  | 'HOST_UNAVAILABLE'
  | 'PAGE_CLOSED'
  | 'EVAL_TIMEOUT'
  | 'EVAL_TERMINATED'
  | 'EVAL_BUSY'
  | 'PAGE_UNRESPONSIVE'
  | 'RESULT_NOT_SERIALIZABLE'
  | 'EVAL_QUEUE_FULL'
  | 'STYLE_TOO_LARGE'
  | 'STYLE_LIMIT_REACHED'
  | 'STYLE_NOT_FOUND'

export const DEFAULT_LOCAL_AGENT_BROWSER_CONFIG: LocalAgentBrowserConfig = {
  enabled: true,
  allowedOrigins: [],
  blockedOrigins: [],
  approvedOrigins: [],
  maxTabsPerThread: 8,
  idleCloseMinutes: 10,
  screenshotFormat: 'jpeg',
  screenshotQuality: 70,
  trustedMode: false,
  pageScript: true,
  autoFocusPanel: true,
  runtimeViewport: { ...DEFAULT_BROWSER_RUNTIME_VIEWPORT },
  contentStyles: [],
}

export const MIN_BROWSER_IDLE_CLOSE_MINUTES = 0
export const MAX_BROWSER_IDLE_CLOSE_MINUTES = 120
export const MIN_BROWSER_TABS_PER_THREAD = 1
export const MAX_BROWSER_TABS_PER_THREAD = 20
export const MIN_BROWSER_SCREENSHOT_QUALITY = 30
export const MAX_BROWSER_SCREENSHOT_QUALITY = 95
export const MAX_BROWSER_ORIGIN_RULES = 50

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(num)))
}

function normalizeOriginRules(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const rules: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const rule = item.trim()
    if (!rule || seen.has(rule)) continue
    seen.add(rule)
    rules.push(rule.slice(0, 200))
    if (rules.length >= MAX_BROWSER_ORIGIN_RULES) break
  }
  return rules
}

export function normalizeBrowserRuntimeViewport(value: unknown): BrowserRuntimeViewport {
  if (!value || typeof value !== 'object') return { ...DEFAULT_BROWSER_RUNTIME_VIEWPORT }
  const record = value as Record<string, unknown>
  return {
    width: clampNumber(record.width, DEFAULT_BROWSER_RUNTIME_VIEWPORT.width, MIN_BROWSER_RUNTIME_VIEWPORT_WIDTH, MAX_BROWSER_RUNTIME_VIEWPORT_WIDTH),
    height: clampNumber(record.height, DEFAULT_BROWSER_RUNTIME_VIEWPORT.height, MIN_BROWSER_RUNTIME_VIEWPORT_HEIGHT, MAX_BROWSER_RUNTIME_VIEWPORT_HEIGHT),
    // 截图缩放走现有管线，不改页面 zoom。
    deviceScaleFactor: 1,
  }
}

/** 只接受 http(s) 的真实来源字符串（含端口）。 */
export function normalizeContentStyleOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const parsed = new URL(value.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export function normalizeBrowserContentStyles(value: unknown): BrowserContentStyle[] {
  if (!Array.isArray(value)) return []
  const byOrigin = new Map<string, number>()
  const seenIds = new Set<string>()
  let totalBytes = 0
  const styles: BrowserContentStyle[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const origin = normalizeContentStyleOrigin(record.origin)
    const css = typeof record.css === 'string' ? record.css : ''
    const id = typeof record.id === 'string' ? record.id.trim().slice(0, 80) : ''
    if (!origin || !css || !id || seenIds.has(id)) continue
    const bytes = utf8ByteLength(css)
    if (bytes > MAX_CONTENT_STYLE_BYTES) continue
    if (totalBytes + bytes > MAX_CONTENT_STYLES_TOTAL_BYTES) break
    const count = byOrigin.get(origin) ?? 0
    if (count >= MAX_CONTENT_STYLES_PER_ORIGIN) continue
    if (byOrigin.size >= MAX_CONTENT_STYLE_ORIGINS && count === 0) continue
    seenIds.add(id)
    byOrigin.set(origin, count + 1)
    totalBytes += bytes
    styles.push({
      id,
      origin,
      css,
      ...(typeof record.description === 'string' && record.description.trim() ? { description: record.description.trim().slice(0, 200) } : {}),
      createdAt: Number.isFinite(Number(record.createdAt)) ? Math.trunc(Number(record.createdAt)) : 0,
    })
  }
  return styles
}

export function normalizeLocalAgentBrowserConfig(value: unknown): LocalAgentBrowserConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_LOCAL_AGENT_BROWSER_CONFIG, allowedOrigins: [], blockedOrigins: [], approvedOrigins: [], runtimeViewport: { ...DEFAULT_BROWSER_RUNTIME_VIEWPORT }, contentStyles: [] }
  const record = value as Record<string, unknown>
  return {
    // 缺省开启；只有用户显式关闭才保持关闭。
    enabled: record.enabled !== false,
    // 旧版外部浏览器字段（headless / executablePath / profileName）自然被忽略。
    allowedOrigins: normalizeOriginRules(record.allowedOrigins),
    blockedOrigins: normalizeOriginRules(record.blockedOrigins),
    approvedOrigins: normalizeOriginRules(record.approvedOrigins),
    maxTabsPerThread: clampNumber(record.maxTabsPerThread, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.maxTabsPerThread, MIN_BROWSER_TABS_PER_THREAD, MAX_BROWSER_TABS_PER_THREAD),
    idleCloseMinutes: clampNumber(record.idleCloseMinutes, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.idleCloseMinutes, MIN_BROWSER_IDLE_CLOSE_MINUTES, MAX_BROWSER_IDLE_CLOSE_MINUTES),
    screenshotFormat: record.screenshotFormat === 'png' ? 'png' : 'jpeg',
    screenshotQuality: clampNumber(record.screenshotQuality, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.screenshotQuality, MIN_BROWSER_SCREENSHOT_QUALITY, MAX_BROWSER_SCREENSHOT_QUALITY),
    trustedMode: record.trustedMode === true,
    // 预留字段 evalEnabled 已退役：pageScript 默认开启，只有显式 pageScript=false 才关闭。
    pageScript: record.pageScript !== false,
    // 默认开启；用户显式关闭才不跟随。
    autoFocusPanel: record.autoFocusPanel !== false,
    runtimeViewport: normalizeBrowserRuntimeViewport(record.runtimeViewport),
    contentStyles: normalizeBrowserContentStyles(record.contentStyles),
  }
}
