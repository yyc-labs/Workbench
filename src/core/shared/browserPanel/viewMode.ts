import { APP_BROWSER_CLEAN_PARTITION, APP_BROWSER_PARTITION } from '../types'
import type { BrowserPanelViewMode } from './types'

/**
 * 内置浏览器视图引擎规则（主进程 / renderer 共用）。
 *
 * 默认 WebContentsView；少数带反自动化检测的站点在 WebContentsView 下会进入
 * 无限重载循环，内置改走 <webview> guest（Orca 同款形态）。用户手动切换写入
 * 的规则优先于内置名单，因此任何内置站点都能随时切回 WebContentsView。
 */

/** BOSS 直聘：WebContentsView 下 SEO/SPA 入口互相踢导致白屏/无限刷新，<webview> 下稳定。 */
export const DEFAULT_WEBVIEW_HOSTS: readonly string[] = ['zhipin.com']

export type BrowserPanelViewModeRules = Record<string, BrowserPanelViewMode>

export function normalizeBrowserPanelViewMode(value: unknown): BrowserPanelViewMode | undefined {
  return value === 'webview' || value === 'webcontentsview' ? value : undefined
}

/** 把用户输入的域名/URL 归一化为小写 hostname；非法输入返回空串。 */
export function normalizeBrowserPanelViewModeHost(value: string): string {
  const trimmed = value.trim().toLowerCase()
  if (!trimmed || /[\s\\]/.test(trimmed)) return ''
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const host = new URL(candidate).hostname.toLowerCase().replace(/\.$/, '')
    if (!host || !host.includes('.') || /[^a-z0-9.-]/.test(host)) return ''
    return host
  } catch {
    return ''
  }
}

export function browserPanelViewModeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** 内置 webview 名单站点使用独立干净分区（§4 三条件之一），其余沿用主分区延续登录态。 */
export function browserPanelViewPartition(url: string): string {
  const hostname = browserPanelViewModeHostname(url)
  if (DEFAULT_WEBVIEW_HOSTS.some((host) => hostMatches(hostname, host))) return APP_BROWSER_CLEAN_PARTITION
  return APP_BROWSER_PARTITION
}

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

/** 域名规则解析：更具体的 hostname 优先；无用户规则时回落内置名单。 */
export function resolveBrowserPanelViewMode(url: string, rules: BrowserPanelViewModeRules = {}): BrowserPanelViewMode {
  const hostname = browserPanelViewModeHostname(url)
  if (!hostname) return 'webcontentsview'
  let matchedDomain = ''
  let matchedMode: BrowserPanelViewMode | undefined
  for (const [rawDomain, rawMode] of Object.entries(rules)) {
    const domain = normalizeBrowserPanelViewModeHost(rawDomain)
    const mode = normalizeBrowserPanelViewMode(rawMode)
    if (!domain || !mode || !hostMatches(hostname, domain)) continue
    if (domain.length > matchedDomain.length) {
      matchedDomain = domain
      matchedMode = mode
    }
  }
  if (matchedMode) return matchedMode
  if (DEFAULT_WEBVIEW_HOSTS.some((host) => hostMatches(hostname, host))) return 'webview'
  return 'webcontentsview'
}

/** 持久化数据水合：只保留合法 hostname 与合法引擎值。 */
export function normalizeBrowserPanelViewModeRules(value: unknown): BrowserPanelViewModeRules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const rules: BrowserPanelViewModeRules = {}
  for (const [rawDomain, rawMode] of Object.entries(value as Record<string, unknown>)) {
    const domain = normalizeBrowserPanelViewModeHost(rawDomain)
    const mode = normalizeBrowserPanelViewMode(rawMode)
    if (!domain || !mode) continue
    rules[domain] = mode
  }
  return rules
}
