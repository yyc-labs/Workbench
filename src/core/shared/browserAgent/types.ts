/** 本地 Agent 浏览器能力：外部 Edge + CDP，独立实例与独立 profile。 */

export type LocalAgentBrowserScreenshotFormat = 'jpeg' | 'png'

export interface LocalAgentBrowserConfig {
  /** 总开关：关闭时工具定义不下发给模型。 */
  enabled: boolean
  /** 默认无头运行；用户可切有头观察（切换需重启浏览器）。 */
  headless: boolean
  /** 为空时按平台探测 Edge→Chrome。 */
  executablePath?: string
  /** 专用 profile 目录名；仅允许字母数字与 -_，预留给多账号命名。 */
  profileName: string
  /** 允许访问的来源；为空表示不限制（blockedOrigins 始终优先）。 */
  allowedOrigins: string[]
  blockedOrigins: string[]
  /** 每个会话标签页上限。 */
  maxTabsPerThread: number
  /** 会话无浏览器调用后关闭其标签页；0 表示不关闭。 */
  idleCloseMinutes: number
  screenshotFormat: LocalAgentBrowserScreenshotFormat
  screenshotQuality: number
  /** 预留：JS 执行能力，首版固定不可用。 */
  evalEnabled: boolean
}

/** user = 用户打开的共享可见窗口（Agent 会接管）；agent = Agent 自己托管的窗口。 */
export type LocalAgentBrowserMode = 'idle' | 'agent' | 'user'

export interface LocalAgentBrowserTabInfo {
  id: string
  threadId: string
  title: string
  url: string
  active: boolean
}

export interface LocalAgentBrowserStatus {
  mode: LocalAgentBrowserMode
  headless: boolean
  profilePath: string
  tabs: LocalAgentBrowserTabInfo[]
  standalonePid?: number
}

/** 标签恢复策略：native=跟随浏览器自带“恢复上次会话”；snapshot=使用应用自己的 last-tabs 快照。 */
export type LocalAgentBrowserRestorePolicy = 'native' | 'snapshot'

export interface LocalAgentBrowserTestResult {
  ok: boolean
  executablePath?: string
  profilePath?: string
  errorCode?: LocalAgentBrowserErrorCode
  message?: string
}

export interface LocalAgentBrowserOperationResult {
  ok: boolean
  errorCode?: LocalAgentBrowserErrorCode
  message?: string
}

export type LocalAgentBrowserErrorCode =
  | 'BROWSER_DISABLED'
  | 'BROWSER_NOT_INSTALLED'
  | 'BROWSER_START_FAILED'
  | 'BROWSER_PROFILE_LOCKED'
  | 'BROWSER_STANDALONE_ACTIVE'
  | 'BROWSER_IN_USE'
  | 'CDP_UNAVAILABLE'
  | 'NO_ACTIVE_TAB'
  | 'TAB_NOT_FOUND'
  | 'INVALID_URL'
  | 'URL_BLOCKED'
  | 'NAVIGATION_FAILED'
  | 'NAVIGATION_TIMEOUT'
  | 'TARGET_NOT_FOUND'
  | 'STALE_REF'
  | 'ACTION_FAILED'
  | 'ACTION_TIMEOUT'
  | 'SCREENSHOT_FAILED'
  | 'IMAGE_BUDGET_EXCEEDED'
  | 'EVAL_DISABLED'
  | 'DOWNLOAD_BLOCKED'
  | 'BROWSER_CRASHED'
  | 'CANCELLED'

export const DEFAULT_LOCAL_AGENT_BROWSER_CONFIG: LocalAgentBrowserConfig = {
  enabled: true,
  headless: true,
  executablePath: undefined,
  profileName: 'default',
  allowedOrigins: [],
  blockedOrigins: [],
  maxTabsPerThread: 8,
  idleCloseMinutes: 10,
  screenshotFormat: 'jpeg',
  screenshotQuality: 70,
  evalEnabled: false,
}

export const MIN_BROWSER_IDLE_CLOSE_MINUTES = 0
export const MAX_BROWSER_IDLE_CLOSE_MINUTES = 120
export const MIN_BROWSER_TABS_PER_THREAD = 1
export const MAX_BROWSER_TABS_PER_THREAD = 20
export const MIN_BROWSER_SCREENSHOT_QUALITY = 30
export const MAX_BROWSER_SCREENSHOT_QUALITY = 95
export const MAX_BROWSER_ORIGIN_RULES = 50

const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/i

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

export function normalizeLocalAgentBrowserProfileName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  return PROFILE_NAME_PATTERN.test(raw) ? raw : DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.profileName
}

export function normalizeLocalAgentBrowserConfig(value: unknown): LocalAgentBrowserConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_LOCAL_AGENT_BROWSER_CONFIG }
  const record = value as Record<string, unknown>
  const executablePath = typeof record.executablePath === 'string' && record.executablePath.trim() ? record.executablePath.trim() : undefined
  return {
    // 缺省开启；只有用户显式关闭才保持关闭。
    enabled: record.enabled !== false,
    headless: record.headless !== false,
    executablePath,
    profileName: normalizeLocalAgentBrowserProfileName(record.profileName),
    allowedOrigins: normalizeOriginRules(record.allowedOrigins),
    blockedOrigins: normalizeOriginRules(record.blockedOrigins),
    maxTabsPerThread: clampNumber(record.maxTabsPerThread, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.maxTabsPerThread, MIN_BROWSER_TABS_PER_THREAD, MAX_BROWSER_TABS_PER_THREAD),
    idleCloseMinutes: clampNumber(record.idleCloseMinutes, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.idleCloseMinutes, MIN_BROWSER_IDLE_CLOSE_MINUTES, MAX_BROWSER_IDLE_CLOSE_MINUTES),
    screenshotFormat: record.screenshotFormat === 'png' ? 'png' : 'jpeg',
    screenshotQuality: clampNumber(record.screenshotQuality, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.screenshotQuality, MIN_BROWSER_SCREENSHOT_QUALITY, MAX_BROWSER_SCREENSHOT_QUALITY),
    evalEnabled: record.evalEnabled === true,
  }
}
