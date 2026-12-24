import { app, type Session } from 'electron'

/**
 * 内置浏览器 UA 身份（对齐 Orca 的 Native 默认模式）。
 *
 * Orca 默认保留 `Electron/x`、只剥 App token：Cloudflare、Google 登录与 BOSS 直聘
 * 都接受这份原生身份；把 UA 伪装成纯 Chrome 反而会让带 CDP 的内嵌浏览器被
 * BOSS 直聘判为「伪装浏览器」，在 jobs 页加载约 1 秒后强制重定向回城市首页。
 */

const CHROMIUM_ENGINE_COMMENT = '(KHTML, like Gecko)'
const GOOGLE_AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com'])

export type BrowserUserAgentIdentity = Readonly<{
  /** 当前生效身份：Orca Native，只去掉 App token。 */
  userAgent: string
  /** Electron 原生身份：只去掉 App token，供 Google 登录等站点使用。 */
  electronUserAgent: string
  /** 标准 Chrome 形态：额外去掉 Electron token，供站点例外使用。 */
  cleanUserAgent: string
}>

let identity: BrowserUserAgentIdentity | null = null

export function stripElectronToken(userAgent: string): string {
  return userAgent.replace(/\s+Electron\/\S+/, '')
}

/** 仅在引擎注释与 Chrome/ 之间剥掉 App token，避免误吃 OS/引擎字段。 */
export function stripAppToken(userAgent: string): string {
  if (!userAgent.includes(CHROMIUM_ENGINE_COMMENT)) return userAgent
  return userAgent.replace(/(\)\s+)(?:[^)\s]+\s+)*?(Chrome\/)/, '$1$2')
}

export function cleanElectronUserAgent(userAgent: string): string {
  if (!userAgent.includes(CHROMIUM_ENGINE_COMMENT)) return userAgent
  return stripElectronToken(stripAppToken(userAgent))
}

/** 必须在第一个 BrowserWindow / Session 创建前调用。 */
export function initializeBrowserProcessUserAgent(): BrowserUserAgentIdentity {
  if (identity) return identity
  if (app.isReady()) {
    throw new Error('Browser process user agent must be initialized before Electron readiness')
  }
  const originalFallback = app.userAgentFallback
  const electronUserAgent = stripAppToken(originalFallback)
  const cleanUserAgent = cleanElectronUserAgent(electronUserAgent)
  // Native 模式：仅剥 App token，保留 Electron token（对齐 Orca 默认值）。
  app.userAgentFallback = electronUserAgent
  identity = Object.freeze({ userAgent: electronUserAgent, electronUserAgent, cleanUserAgent })
  return identity
}

export function getBrowserUserAgentIdentity(): BrowserUserAgentIdentity {
  if (!identity) return initializeBrowserProcessUserAgent()
  return identity
}

function hostnameOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function isGoogleAuthUrl(rawUrl: string): boolean {
  const hostname = hostnameOf(rawUrl)
  return hostname !== null && GOOGLE_AUTH_HOSTS.has(hostname)
}

function userAgentHeaderKey(headers: Record<string, string>): string | undefined {
  return Object.keys(headers).find((key) => key.toLowerCase() === 'user-agent')
}

function stripClientHints(headers: Record<string, string>): void {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase().startsWith('sec-ch-ua')) delete headers[key]
  }
}

/**
 * 在浏览器分区上同步出站 UA 头：默认保持 Electron 原生身份（Native），
 * 仅清掉残留 App token；Google 登录等拒绝伪装的站点显式恢复原生身份。
 * 与 `app.userAgentFallback` 配合，保证 `navigator.userAgent` 与请求头一致。
 */
export function installBrowserUserAgentPolicy(target: Session): () => void {
  const listener = (details: Electron.OnBeforeSendHeadersListenerDetails, callback: (response: Electron.BeforeSendResponse) => void): void => {
    const headers = details.requestHeaders
    const key = userAgentHeaderKey(headers)
    const current = key ? headers[key] : ''
    if (isGoogleAuthUrl(details.url)) {
      const { electronUserAgent } = getBrowserUserAgentIdentity()
      if (current !== electronUserAgent) {
        stripClientHints(headers)
        headers[key ?? 'User-Agent'] = electronUserAgent
      }
    } else if (current !== getBrowserUserAgentIdentity().electronUserAgent) {
      // 保留 Electron token，只剥掉可能残留的 App token。
      headers[key ?? 'User-Agent'] = stripAppToken(current)
    }
    callback({ requestHeaders: headers })
  }
  target.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, listener)
  return () => {
    try {
      target.webRequest.onBeforeSendHeaders(listener)
    } catch {
      // 会话可能已销毁。
    }
  }
}
