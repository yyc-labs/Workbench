/** 本地 Agent 浏览器能力：接管应用内嵌 WebContentsView（与用户面板共用会话）。 */

export type LocalAgentBrowserScreenshotFormat = 'jpeg' | 'png'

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
  /** 预留：页面内 eval，首版固定不可用。 */
  evalEnabled: boolean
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
}

export interface LocalAgentBrowserStatus {
  enabled: boolean
  /** CDP 桥是否已连接到应用自身。 */
  connected: boolean
  trustedMode: boolean
  tabs: LocalAgentBrowserTabInfo[]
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
  evalEnabled: false,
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

export function normalizeLocalAgentBrowserConfig(value: unknown): LocalAgentBrowserConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_LOCAL_AGENT_BROWSER_CONFIG, allowedOrigins: [], blockedOrigins: [], approvedOrigins: [] }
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
    evalEnabled: record.evalEnabled === true,
  }
}
