/** 浏览器工具的 URL 策略：纯函数，主进程与测试共用。 */

export type BrowserUrlDecision = { ok: true; url: URL } | { ok: false; code: 'INVALID_URL' | 'URL_BLOCKED'; reason: string }

export interface BrowserUrlPolicy {
  allowedOrigins: readonly string[]
  blockedOrigins: readonly string[]
}

/** 只接受无凭据的 http/https 地址。 */
export function parseHttpUrl(input: string): URL | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url
}

/** 规则写法：example.com、*.example.com、example.com:8080、https://example.com。 */
export function normalizeOriginRule(rule: string): string {
  let value = rule.trim().toLowerCase()
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  value = value.split('/')[0] ?? ''
  return value
}

export function originMatchesRule(url: URL, rule: string): boolean {
  const normalized = normalizeOriginRule(rule)
  if (!normalized) return false
  const host = url.hostname.toLowerCase()
  if (normalized.startsWith('*.')) {
    const suffix = normalized.slice(2)
    return Boolean(suffix) && (host === suffix || host.endsWith(`.${suffix}`))
  }
  if (normalized.includes(':')) return url.host.toLowerCase() === normalized
  return host === normalized
}

export function evaluateBrowserNavigation(rawUrl: string, policy: BrowserUrlPolicy): BrowserUrlDecision {
  const url = parseHttpUrl(rawUrl)
  if (!url) return { ok: false, code: 'INVALID_URL', reason: 'Only http(s) URLs without credentials are allowed.' }
  if (policy.blockedOrigins.some((rule) => originMatchesRule(url, rule))) {
    return { ok: false, code: 'URL_BLOCKED', reason: `The origin ${url.origin} is blocked by settings.` }
  }
  if (policy.allowedOrigins.length > 0 && !policy.allowedOrigins.some((rule) => originMatchesRule(url, rule))) {
    return { ok: false, code: 'URL_BLOCKED', reason: `The origin ${url.origin} is not in the allowed origins list.` }
  }
  return { ok: true, url }
}

export function isHtmlFilePath(filePath: string): boolean {
  return /\.html?$/i.test(filePath)
}

const IGNORABLE_BROWSER_PAGE_URLS = new Set(['about:blank', 'chrome://newtab', 'edge://newtab', 'chrome://new-tab-page', 'edge://new-tab-page', 'chrome://welcome', 'edge://welcome'])

/** 浏览器自带的新标签/欢迎页：不算“恢复了上次会话的标签”。 */
export function isRestorableBrowserTabUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed) return false
  const normalized = trimmed.replace(/\/+$/, '').toLowerCase()
  return !IGNORABLE_BROWSER_PAGE_URLS.has(normalized)
}
