import { net, session } from 'electron'
import { APP_BROWSER_PARTITION } from '../../../shared/types'
import { getBrowserUserAgentIdentity } from './browser-user-agent'

/**
 * 新标签页最近访问卡片的站点图标获取（对齐 Orca 的 BrowserFavicon）。
 *
 * 主进程按 origin 请求 `https://<host>/favicon.ico`，失败时解析首页
 * `<link rel="icon">`，转成 data URL 返回给渲染层，避免 renderer 跨域和 CSP 限制。
 */

const MAX_ICON_BYTES = 256 * 1024
const MAX_HTML_BYTES = 512 * 1024
const FETCH_TIMEOUT_MS = 5000
const CACHE_LIMIT = 120

const cache = new Map<string, string | null>()

function originOf(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

function requestOptions() {
  return {
    session: session.fromPartition(APP_BROWSER_PARTITION),
    headers: { 'User-Agent': getBrowserUserAgentIdentity().userAgent },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  }
}

async function fetchIconDataUrl(url: string): Promise<string | null> {
  const response = await net.fetch(url, requestOptions())
  if (!response.ok) return null
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim()
  if (!/^image\//i.test(contentType)) return null
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length === 0 || buffer.length > MAX_ICON_BYTES) return null
  return `data:${contentType};base64,${buffer.toString('base64')}`
}

/** 从首页 HTML 的 `<link rel="icon">` / `shortcut icon` 里找图标地址。 */
async function fetchIconFromHtml(origin: string): Promise<string | null> {
  const response = await net.fetch(origin, requestOptions())
  if (!response.ok) return null
  const html = (await response.text()).slice(0, MAX_HTML_BYTES)
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? []
  for (const tag of linkTags) {
    if (!/\brel\s*=\s*["'][^"']*\bicon\b[^"']*["']/i.test(tag)) continue
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)
    if (!hrefMatch) continue
    try {
      const iconUrl = new URL(hrefMatch[1], origin).toString()
      if (iconUrl.startsWith('http://') || iconUrl.startsWith('https://')) {
        const icon = await fetchIconDataUrl(iconUrl)
        if (icon) return icon
      }
    } catch {
      // 跳过非法 href，继续找下一个 link。
    }
  }
  return null
}

/** 按 origin 缓存站点图标；失败也缓存 null，避免每次新建标签都重复请求不可达站点。 */
export async function fetchBrowserFaviconDataUrl(rawUrl: string): Promise<string | null> {
  const origin = originOf(rawUrl)
  if (!origin) return null
  const cached = cache.get(origin)
  if (cached !== undefined) return cached

  let icon: string | null = null
  try {
    icon = await fetchIconDataUrl(`${origin}/favicon.ico`)
  } catch {
    // 根路径没有图标时继续解析首页。
  }
  if (!icon) {
    try {
      icon = await fetchIconFromHtml(origin)
    } catch {
      // 站点不可达时由渲染层回落字母徽章。
    }
  }

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(origin, icon)
  return icon
}
