import { type Browser, chromium, type Page } from 'playwright-core'

/**
 * Playwright ↔ 应用内嵌视图的 CDP 桥。
 *
 * 用 `chromium.connectOverCDP` 连到应用自身的 loopback 调试端口；页面归属靠访客预加载
 * 暴露的 `window.__wbBrowserTabId` 映射（每次文档加载都由 preload 重新写入）。
 * 主窗口 React 页没有该标记，永远解析不到标签，也就不会被 Agent 操作。
 */

export interface AgentBrowserBridge {
  connect: () => Promise<Browser>
  allPages: () => Promise<Page[]>
  resolvePage: (tabId: string) => Promise<Page | null>
  waitForPage: (tabId: string, timeoutMs?: number) => Promise<Page | null>
  isConnected: () => boolean
  disconnect: () => Promise<void>
}

export function createAgentBrowserBridge(deps: { getPort: () => Promise<number | null>; onDisconnected?: () => void }) {
  let browser: Browser | null = null
  let connecting: Promise<Browser> | null = null
  const tabByPage = new WeakMap<Page, string>()

  async function connect(): Promise<Browser> {
    if (browser?.isConnected()) return browser
    if (connecting) return connecting
    connecting = (async () => {
      const port = await deps.getPort()
      if (!port) throw new Error('CDP endpoint is not available yet.')
      const connected = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
      browser = connected
      connected.on('disconnected', () => {
        browser = null
        deps.onDisconnected?.()
      })
      return connected
    })().finally(() => {
      connecting = null
    })
    return connecting
  }

  async function allPages(): Promise<Page[]> {
    const connected = await connect()
    // persist:app-browser 可能是独立 BrowserContext；必须跨 context 找页，不能只看第一个。
    const pages = connected.contexts().flatMap((context) => context.pages())
    return pages.filter((page) => !page.isClosed())
  }

  async function pageTabId(page: Page): Promise<string | null> {
    const cached = tabByPage.get(page)
    if (cached) return cached
    try {
      const marker = await page.evaluate(() => (globalThis as { __wbBrowserTabId?: unknown }).__wbBrowserTabId)
      if (typeof marker === 'string' && marker) {
        tabByPage.set(page, marker)
        return marker
      }
    } catch {
      // 页面尚未有可求值的文档（about:blank 早期/崩溃）：下次再试。
    }
    return null
  }

  async function resolvePage(tabId: string): Promise<Page | null> {
    for (const page of await allPages()) {
      if ((await pageTabId(page)) === tabId) return page
    }
    return null
  }

  async function waitForPage(tabId: string, timeoutMs = 8_000): Promise<Page | null> {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      const page = await resolvePage(tabId).catch(() => null)
      if (page) return page
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    return null
  }

  async function disconnect(): Promise<void> {
    const current = browser
    browser = null
    if (current?.isConnected()) await current.close().catch(() => undefined)
  }

  return {
    connect,
    allPages,
    resolvePage,
    waitForPage,
    isConnected: () => Boolean(browser?.isConnected()),
    disconnect,
  } satisfies AgentBrowserBridge
}
