import { normalizeBrowserUrlInput } from './browserPanelModel'

/** 地址栏兜底搜索引擎（可在本应用 header 上切换）。 */
export type BrowserSearchEngine = 'baidu' | 'google'

export const BROWSER_SEARCH_ENGINES: readonly BrowserSearchEngine[] = ['baidu', 'google']
export const DEFAULT_BROWSER_SEARCH_ENGINE: BrowserSearchEngine = 'baidu'

const SEARCH_ENGINE_URLS: Record<BrowserSearchEngine, string> = {
  baidu: 'https://www.baidu.com/s?wd=',
  google: 'https://www.google.com/search?q=',
}

export function normalizeBrowserSearchEngine(value: unknown): BrowserSearchEngine {
  return value === 'google' ? 'google' : 'baidu'
}

export function buildBrowserSearchUrl(query: string, engine: BrowserSearchEngine = DEFAULT_BROWSER_SEARCH_ENGINE): string {
  return `${SEARCH_ENGINE_URLS[engine]}${encodeURIComponent(query.trim())}`
}

/**
 * 判断地址栏输入是不是搜索词而不是网址。
 *
 * 只有用户显式带域名后缀（如 `.com` / `.cn` / `.中国`）时才补 `https://` 当网址导航；
 * 没带后缀的单段词（如 `deepseek`、`BOSS 直聘`）不再自动补 `.com`，一律走搜索引擎。
 * 例外：显式协议、localhost / IP / host:port 等本地开发地址、本地文件路径仍按地址导航。
 */
export function isBrowserSearchQuery(raw: string): boolean {
  const value = raw.trim()
  if (!value || /\s/.test(value)) return Boolean(value)
  if (/^(https?|yyc-workbench|file):\/\//i.test(value)) return false
  // Windows 盘符路径 / UNC 路径：交给 normalizeBrowserUrlInput 转 file://
  if (/^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\]+\\/.test(value)) return false
  if (/^(localhost|127\.0\.0\.1|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(value)) return false
  if (/^[\w.-]+:\d{2,5}(?:[/?#]|$)/.test(value)) return false
  if (/^(\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#]|$)/.test(value)) return false
  // 域名：点号后跟字母 TLD（兼容中文 IDN TLD），可带路径/查询/片段。
  if (/^[^\s/\\:@?#%]+[.。]\p{L}[\p{L}\p{N}-]*(?:[/?#][^\s]*)?$/u.test(value)) return false
  return true
}

export interface BrowserAddressResolution {
  url: string
  isSearch: boolean
  /** 原始输入：网址加载失败时用它回退到搜索。 */
  query: string
}

/** 地址栏提交解析：搜索词走所选引擎，其余走既有 URL 归一化；非法协议返回 null。 */
export function resolveBrowserAddressInput(raw: string, engine: BrowserSearchEngine = DEFAULT_BROWSER_SEARCH_ENGINE, options: { allowFile?: boolean } = {}): BrowserAddressResolution | null {
  const query = raw.trim()
  if (!query) return null
  // 显式非白名单协议（javascript:/data: 等）一律拒绝，不交给搜索引擎；
  // Windows 盘符路径形如 `C:\...`，先排除再判协议。
  const isLocalFileInput = /^[a-zA-Z]:[\\/]/.test(query) || /^\\\\[^\\]+\\/.test(query)
  const isHostPortInput = /^[\w.-]+:\d{2,5}(?:[/?#]|$)/.test(query)
  if (!isLocalFileInput && !isHostPortInput && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(query) && !/^(https?|yyc-workbench|file):\/\//i.test(query)) return null
  if (isBrowserSearchQuery(query)) {
    return { url: buildBrowserSearchUrl(query, engine), isSearch: true, query }
  }
  const url = normalizeBrowserUrlInput(query, options)
  if (!url) return null
  return { url, isSearch: false, query }
}
