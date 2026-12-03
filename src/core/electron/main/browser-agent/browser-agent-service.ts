import type { ChildProcess } from 'node:child_process'
import { nativeImage } from 'electron'
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core'
import type { LocalAgentBrowserConfig, LocalAgentBrowserErrorCode, LocalAgentBrowserOperationResult, LocalAgentBrowserStatus, LocalAgentBrowserTabInfo, LocalAgentBrowserTestResult } from '../../../shared/browserAgent/types'
import { evaluateBrowserNavigation, isRestorableBrowserTabUrl } from '../../../shared/browserAgent/urlPolicy'
import { MAX_OUTPUT_IMAGE_BYTES, MAX_OUTPUT_IMAGE_DIMENSION } from '../local-agent/image-format'
import { resizeToFit } from '../local-agent/image-normalize'
import {
  buildAgentEdgeArgs,
  clearEdgeSession,
  connectOverCdp,
  type EdgeSessionRecord,
  ensureBrowserAgentProfile,
  findFreeLoopbackPort,
  isProcessAlive,
  killProcess,
  type PersistedBrowserTab,
  probeCdp,
  readEdgeSession,
  readLastTabs,
  resolveBrowserAgentProfilePath,
  resolveBrowserExecutable,
  spawnAgentEdge,
  waitForExit,
  writeEdgeSession,
  writeLastTabs,
} from './edge-runtime'
import { BrowserPathError, isFilePageInsideProject, resolveProjectHtmlTarget } from './file-path'
import { collectBrowserSnapshot } from './snapshot-script'
import { serializeBrowserSnapshot } from './snapshot-serialize'

const NAVIGATION_TIMEOUT_MS = 30_000
const ACTION_TIMEOUT_MS = 5_000
const WAIT_TIMEOUT_MS = 10_000
const MAX_WAIT_TIMEOUT_MS = 30_000
const DEFAULT_SCROLL_AMOUNT = 600

export interface BrowserAgentToolInput {
  name: string
  args: Record<string, unknown>
  projectId: string
  projectPath: string
  threadId?: string
  runId?: string
}

export interface BrowserToolImage {
  dataUrl: string
  mimeType: string
  width: number
  height: number
  label?: string
}

export interface BrowserToolOutcome {
  ok: boolean
  summary: string
  detail?: string
  data?: Record<string, unknown>
  error?: string
  code?: LocalAgentBrowserErrorCode | 'INVALID_ARGS'
  image?: BrowserToolImage
}

export interface BrowserAgentServiceDeps {
  getUserDataPath: () => string
  getConfig: () => LocalAgentBrowserConfig
  emitStatus: (status: LocalAgentBrowserStatus) => void
}

class BrowserToolError extends Error {
  constructor(
    public readonly code: LocalAgentBrowserErrorCode | 'INVALID_ARGS',
    message: string,
  ) {
    super(message)
  }
}

type ThreadEntry = {
  pages: Page[]
  activePageId: string | null
  idleTimer: NodeJS.Timeout | null
}

function readString(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? (args[key] as string).trim() : ''
}

function readNumber(args: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = Number(args[key])
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname === '/' ? '' : parsed.pathname
    return `${parsed.host}${path}`.slice(0, 160)
  } catch {
    return url.slice(0, 160)
  }
}

function encodeScreenshot(buffer: Buffer, config: LocalAgentBrowserConfig): BrowserToolImage {
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) throw new BrowserToolError('SCREENSHOT_FAILED', 'The screenshot could not be decoded.')
  let current = resizeToFit(image, MAX_OUTPUT_IMAGE_DIMENSION)
  let mimeType = config.screenshotFormat === 'png' ? 'image/png' : 'image/jpeg'
  let output = config.screenshotFormat === 'png' ? current.toPNG() : current.toJPEG(config.screenshotQuality)
  if (output.byteLength > MAX_OUTPUT_IMAGE_BYTES && mimeType === 'image/png') {
    mimeType = 'image/jpeg'
    output = current.toJPEG(82)
  }
  if (output.byteLength > MAX_OUTPUT_IMAGE_BYTES) {
    current = resizeToFit(current, 1_024)
    mimeType = 'image/jpeg'
    output = current.toJPEG(75)
  }
  if (output.byteLength > MAX_OUTPUT_IMAGE_BYTES) throw new BrowserToolError('SCREENSHOT_FAILED', 'The screenshot is still too large after compression.')
  const size = current.getSize()
  return { dataUrl: `data:${mimeType};base64,${output.toString('base64')}`, mimeType, width: size.width, height: size.height }
}

export function createBrowserAgentService(deps: BrowserAgentServiceDeps) {
  let browser: Browser | null = null
  let context: BrowserContext | null = null
  let agentChild: ChildProcess | null = null
  let starting: Promise<BrowserContext> | null = null
  let startedHeadless: boolean | null = null
  let startedProfile: string | null = null
  /** 用户打开的共享可见窗口（带 CDP，Agent 可接管）。 */
  let userBrowserPid: number | undefined
  let userBrowserPort: number | null = null
  /** 当前连接的浏览器归属：agent=Agent 自管；user=用户共享窗口。 */
  let browserOwner: 'agent' | 'user' | null = null
  let initialized: Promise<void>
  let lastActingThreadId: string | null = null
  const projectPathByThread = new Map<string, string>()
  let pageSeq = 0
  let statusTimer: NodeJS.Timeout | null = null
  let tabsPersistTimer: NodeJS.Timeout | null = null
  let browserExitTimer: NodeJS.Timeout | null = null
  let queueTail: Promise<unknown> = Promise.resolve()

  const threadEntries = new Map<string, ThreadEntry>()
  const pagesById = new Map<string, Page>()
  const pageIdByPage = new WeakMap<Page, string>()
  const pageThread = new WeakMap<Page, string>()
  const pageEpoch = new WeakMap<Page, number>()
  const snapshotEpoch = new WeakMap<Page, number>()
  const pageTitle = new WeakMap<Page, string>()

  const config = (): LocalAgentBrowserConfig => deps.getConfig()
  const profilePath = (): string => resolveBrowserAgentProfilePath(deps.getUserDataPath(), config().profileName)

  function getStatus(): LocalAgentBrowserStatus {
    const cfg = config()
    const tabs: LocalAgentBrowserTabInfo[] = []
    for (const [threadId, entry] of threadEntries) {
      for (const page of entry.pages) {
        const id = pageIdByPage.get(page)
        if (!id || page.isClosed()) continue
        tabs.push({ id, threadId, title: pageTitle.get(page) ?? '', url: page.url(), active: entry.activePageId === id })
      }
    }
    const mode = isUserBrowserAlive() ? 'user' : browser?.isConnected() ? 'agent' : 'idle'
    return { mode, headless: mode === 'user' ? false : cfg.headless, profilePath: profilePath(), tabs, ...(userBrowserPid ? { standalonePid: userBrowserPid } : {}) }
  }

  function requestStatus(): void {
    if (statusTimer) return
    statusTimer = setTimeout(() => {
      statusTimer = null
      try {
        deps.emitStatus(getStatus())
      } catch {
        // 渲染窗口可能已销毁：状态广播失败不影响浏览器本身。
      }
    }, 30)
  }

  function isUserBrowserAlive(): boolean {
    if (userBrowserPid === undefined) return false
    if (isProcessAlive(userBrowserPid)) return true
    userBrowserPid = undefined
    userBrowserPort = null
    return false
  }

  function getEntry(threadId: string): ThreadEntry {
    let entry = threadEntries.get(threadId)
    if (!entry) {
      entry = { pages: [], activePageId: null, idleTimer: null }
      threadEntries.set(threadId, entry)
    }
    return entry
  }

  function refreshTitle(page: Page): void {
    void page
      .title()
      .then((title) => pageTitle.set(page, title.trim().slice(0, 200)))
      .catch(() => undefined)
  }

  function bumpEpoch(page: Page): void {
    pageEpoch.set(page, (pageEpoch.get(page) ?? 0) + 1)
  }

  function unregisterPage(page: Page): void {
    const id = pageIdByPage.get(page)
    if (!id) return
    pagesById.delete(id)
    pageIdByPage.delete(page)
    const threadId = pageThread.get(page)
    if (threadId) {
      const entry = threadEntries.get(threadId)
      if (entry) {
        entry.pages = entry.pages.filter((item) => item !== page)
        if (entry.activePageId === id) {
          const next = entry.pages.find((item) => !item.isClosed())
          entry.activePageId = next ? (pageIdByPage.get(next) ?? null) : null
        }
      }
    }
    requestStatus()
    scheduleBrowserExit()
    scheduleTabsPersist()
  }

  function registerPage(page: Page, threadId: string, activate = true): void {
    if (pageIdByPage.has(page)) return
    pageSeq += 1
    const id = `tab-${pageSeq}`
    pageIdByPage.set(page, id)
    pagesById.set(id, page)
    pageThread.set(page, threadId)
    pageEpoch.set(page, 0)
    const entry = getEntry(threadId)
    entry.pages.push(page)
    if (activate) entry.activePageId = id
    page.on('dialog', (dialog) => {
      void dialog.dismiss().catch(() => undefined)
    })
    page.on('download', (download) => {
      void download.cancel().catch(() => undefined)
    })
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        bumpEpoch(page)
        refreshTitle(page)
        requestStatus()
        scheduleTabsPersist()
      }
    })
    page.on('close', () => unregisterPage(page))
    page.on('crash', () => unregisterPage(page))
    refreshTitle(page)
    scheduleTabsPersist()
  }

  function adoptNewPage(page: Page): void {
    void (async () => {
      if (pageIdByPage.has(page)) return
      // 只接管由 Agent 页面弹出来的新窗口；用户自己 Ctrl+T/点链接开的新标签对 Agent 不可见。
      const opener = await page.opener().catch(() => null)
      const openerThread = opener ? pageThread.get(opener) : undefined
      if (!opener || !openerThread) return
      const entry = threadEntries.get(openerThread)
      if (entry && entry.pages.length >= config().maxTabsPerThread) {
        void page.close().catch(() => undefined)
        return
      }
      registerPage(page, openerThread)
      requestStatus()
    })()
  }

  function activePageFor(threadId: string): Page | null {
    const entry = threadEntries.get(threadId)
    if (!entry?.activePageId) return null
    const page = pagesById.get(entry.activePageId)
    return page && !page.isClosed() ? page : null
  }

  function clearBrowserExitTimer(): void {
    if (!browserExitTimer) return
    clearTimeout(browserExitTimer)
    browserExitTimer = null
  }

  function hasOwnedPages(): boolean {
    for (const entry of threadEntries.values()) {
      if (entry.pages.some((page) => !page.isClosed())) return true
    }
    return false
  }

  function scheduleBrowserExit(): void {
    clearBrowserExitTimer()
    // 用户共享窗口永远不自动退出：只有 Agent 自管的浏览器才按空闲回收。
    if (browserOwner === 'user' || isUserBrowserAlive()) return
    if (hasOwnedPages() || !browser?.isConnected()) return
    const minutes = config().idleCloseMinutes || 10
    browserExitTimer = setTimeout(() => {
      browserExitTimer = null
      if (hasOwnedPages()) return
      void stopAgentBrowser()
    }, minutes * 60_000)
    browserExitTimer.unref?.()
  }

  function scheduleIdle(threadId: string): void {
    const entry = threadEntries.get(threadId)
    if (!entry) return
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    const minutes = config().idleCloseMinutes
    if (!minutes) return
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null
      void closeThreadPages(threadId)
    }, minutes * 60_000)
    entry.idleTimer.unref?.()
  }

  async function closeThreadPages(threadId: string): Promise<number> {
    const entry = threadEntries.get(threadId)
    if (!entry) return 0
    if (entry.idleTimer) clearTimeout(entry.idleTimer)
    // 关闭前留一份标签快照，用户下次打开共享窗口还能看到 Agent 最后停在哪。
    await persistCurrentTabs()
    threadEntries.delete(threadId)
    const pages = [...entry.pages]
    for (const page of pages) {
      const id = pageIdByPage.get(page)
      if (id) pagesById.delete(id)
      pageIdByPage.delete(page)
      if (!page.isClosed()) await page.close().catch(() => undefined)
    }
    requestStatus()
    scheduleBrowserExit()
    return pages.length
  }

  async function ensureThreadPage(threadId: string): Promise<Page> {
    const ctx = await ensureContext()
    lastActingThreadId = threadId
    clearBrowserExitTimer()
    const entry = getEntry(threadId)
    const active = activePageFor(threadId)
    if (active) {
      scheduleIdle(threadId)
      return active
    }
    const existing = entry.pages.find((page) => !page.isClosed())
    if (existing) {
      entry.activePageId = pageIdByPage.get(existing) ?? null
      scheduleIdle(threadId)
      return existing
    }
    if (entry.pages.length >= config().maxTabsPerThread) {
      const oldest = entry.pages[0]
      if (oldest) await oldest.close().catch(() => undefined)
    }
    const page = await ctx.newPage()
    if (!pageIdByPage.has(page)) registerPage(page, threadId)
    entry.activePageId = pageIdByPage.get(page) ?? null
    scheduleIdle(threadId)
    return page
  }

  async function createThreadPage(threadId: string): Promise<Page> {
    const ctx = await ensureContext()
    lastActingThreadId = threadId
    clearBrowserExitTimer()
    const entry = getEntry(threadId)
    if (entry.pages.filter((page) => !page.isClosed()).length >= config().maxTabsPerThread) {
      throw new BrowserToolError('ACTION_FAILED', `Tab limit reached (${config().maxTabsPerThread}). Close a tab first.`)
    }
    const page = await ctx.newPage()
    if (!pageIdByPage.has(page)) registerPage(page, threadId)
    entry.activePageId = pageIdByPage.get(page) ?? null
    scheduleIdle(threadId)
    requestStatus()
    return page
  }

  async function stopAgentBrowser(): Promise<void> {
    if (browserOwner === 'user') return
    clearBrowserExitTimer()
    await persistCurrentTabs()
    for (const threadId of [...threadEntries.keys()]) {
      const entry = threadEntries.get(threadId)
      if (entry?.idleTimer) clearTimeout(entry.idleTimer)
    }
    threadEntries.clear()
    const currentBrowser = browser
    browser = null
    context = null
    browserOwner = null
    if (currentBrowser?.isConnected()) await currentBrowser.close().catch(() => undefined)
    const currentChild = agentChild
    agentChild = null
    if (currentChild && currentChild.exitCode === null && currentChild.signalCode === null) {
      currentChild.kill()
      await waitForExit(currentChild, 2_000)
    }
    startedHeadless = null
    startedProfile = null
    await clearEdgeSession(deps.getUserDataPath())
    requestStatus()
  }

  /** 接管已有连接：user=用户共享窗口，agent=Agent 自启浏览器。 */
  function setupConnection(connection: { browser: Browser; context: BrowserContext }, owner: 'agent' | 'user'): void {
    browser = connection.browser
    context = connection.context
    browserOwner = owner
    context.on('page', adoptNewPage)
    browser.on('disconnected', () => {
      const wasUser = browserOwner === 'user'
      browser = null
      context = null
      browserOwner = null
      threadEntries.clear()
      clearBrowserExitTimer()
      startedHeadless = null
      startedProfile = null
      if (wasUser && (userBrowserPid === undefined || !isProcessAlive(userBrowserPid))) {
        // 用户窗口真的关掉了才清会话；CDP 瞬断但进程还在时保留端口，下一次工具调用重连。
        userBrowserPid = undefined
        userBrowserPort = null
        void clearEdgeSession(deps.getUserDataPath())
      }
      requestStatus()
    })
  }

  /** 关闭/迁移前的标签快照：只记录 Agent 自己拥有且已导航的页面。 */
  function captureTabsSnapshot(): PersistedBrowserTab[] {
    const tabs: PersistedBrowserTab[] = []
    for (const [threadId, entry] of threadEntries) {
      const projectPath = projectPathByThread.get(threadId) ?? ''
      for (const page of entry.pages) {
        if (page.isClosed()) continue
        const url = page.url()
        if (!url || url === 'about:blank') continue
        tabs.push({ threadId, projectPath, url, active: entry.activePageId === pageIdByPage.get(page) })
        if (tabs.length >= 40) return tabs
      }
    }
    return tabs
  }

  async function persistCurrentTabs(): Promise<void> {
    const tabs = captureTabsSnapshot()
    // 空快照不清除历史：浏览器关闭/空闲回收后，用户仍可下次打开查看 Agent 最后的页面。
    if (tabs.length === 0) return
    await writeLastTabs(deps.getUserDataPath(), tabs).catch(() => undefined)
  }

  /** 页面变化后延迟落盘最近标签，窗口被手动关闭时也能在下次打开时恢复。 */
  function scheduleTabsPersist(): void {
    if (tabsPersistTimer) return
    tabsPersistTimer = setTimeout(() => {
      tabsPersistTimer = null
      void persistCurrentTabs()
    }, 500)
    tabsPersistTimer.unref?.()
  }

  async function isRestorableUrl(url: string, projectPath: string): Promise<boolean> {
    if (url.startsWith('file:')) return projectPath ? isFilePageInsideProject(url, projectPath) : false
    return evaluateBrowserNavigation(url, config()).ok
  }

  /** 把快照里的标签在可见窗口里重开：保留会话归属与当前标签，页面状态由导航重建。 */
  async function restoreTabs(ctx: BrowserContext, tabs: readonly PersistedBrowserTab[]): Promise<void> {
    if (tabs.length === 0) return
    const grouped = new Map<string, PersistedBrowserTab[]>()
    for (const tab of tabs) {
      const list = grouped.get(tab.threadId) ?? []
      list.push(tab)
      grouped.set(tab.threadId, list)
    }
    for (const [threadId, group] of grouped) {
      const entry = getEntry(threadId)
      for (const tab of group.slice(0, config().maxTabsPerThread)) {
        if (!(await isRestorableUrl(tab.url, tab.projectPath))) continue
        // 浏览器可能已按“恢复上次会话”开过同一 URL：直接复用，避免重复标签。
        if (ctx.pages().some((page) => !page.isClosed() && page.url() === tab.url)) continue
        const page = await ctx.newPage().catch(() => null)
        if (!page) continue
        registerPage(page, threadId, tab.active)
        if (tab.active) entry.activePageId = pageIdByPage.get(page) ?? entry.activePageId
        void page.goto(tab.url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => undefined)
      }
      if (!entry.activePageId) {
        const first = entry.pages.find((page) => !page.isClosed())
        entry.activePageId = first ? (pageIdByPage.get(first) ?? null) : null
      }
      scheduleIdle(threadId)
    }
  }

  /**
   * 等浏览器自己恢复完上次会话：profile 若开了“继续上次会话”，启动时会先出现一批标签，
   * 我们据此跳过重复恢复；只有空白/新标签页时才按 last-tabs 补开。
   */
  async function waitForRestoredPages(ctx: BrowserContext): Promise<void> {
    const startedAt = Date.now()
    let lastCount = -1
    let quietSince = Date.now()
    while (Date.now() - startedAt < 2_500) {
      const count = ctx.pages().filter((page) => !page.isClosed() && isRestorableBrowserTabUrl(page.url())).length
      if (count !== lastCount) {
        lastCount = count
        quietSince = Date.now()
      } else if (count > 0 && Date.now() - quietSince >= 600) {
        return
      } else if (count === 0 && Date.now() - startedAt >= 800) {
        return
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 200))
    }
  }

  /** 重连用户窗口时把已有页面按 last-tabs 对回会话归属，保留页面状态而不是重开。 */
  async function adoptExistingPages(ctx: BrowserContext): Promise<void> {
    if (hasOwnedPages()) return
    const remembered = await readLastTabs(deps.getUserDataPath())
    if (remembered.length === 0) return
    const used = new Set<number>()
    for (const page of ctx.pages()) {
      if (page.isClosed()) continue
      const url = page.url()
      if (!url || url === 'about:blank') continue
      const index = remembered.findIndex((tab, i) => !used.has(i) && tab.url === url)
      if (index < 0) continue
      used.add(index)
      const tab = remembered[index]
      const entry = getEntry(tab.threadId)
      if (entry.pages.length >= config().maxTabsPerThread) continue
      projectPathByThread.set(tab.threadId, tab.projectPath)
      registerPage(page, tab.threadId, tab.active)
      if (tab.active) entry.activePageId = pageIdByPage.get(page) ?? entry.activePageId
    }
    for (const entry of threadEntries.values()) {
      if (entry.activePageId) continue
      const first = entry.pages.find((page) => !page.isClosed())
      if (first) entry.activePageId = pageIdByPage.get(first) ?? null
    }
    requestStatus()
  }

  async function ensureContext(): Promise<BrowserContext> {
    await initialized
    const cfgNow = config()
    if (browser?.isConnected() && context) {
      if (browserOwner === 'user') return context
      // 无头/profile 改动需要重启 Agent 自管浏览器；标签页会被回收，下一次工具调用重新建页。
      if (startedHeadless === cfgNow.headless && startedProfile === profilePath()) return context
      await stopAgentBrowser()
    }
    if (starting) return starting
    starting = (async () => {
      const cfg = cfgNow
      const userDataPath = deps.getUserDataPath()
      // 1) 用户共享窗口优先：无论设置是否有头，都接管这个可见窗口。
      if (isUserBrowserAlive()) {
        if (!userBrowserPort) throw new BrowserToolError('BROWSER_PROFILE_LOCKED', 'The shared browser window is running but its debugging endpoint is unavailable.')
        if (!(await probeCdp(userBrowserPort))) throw new BrowserToolError('BROWSER_PROFILE_LOCKED', 'The shared browser window stopped responding to CDP.')
        const connection = await connectOverCdp(userBrowserPort)
        setupConnection(connection, 'user')
        await adoptExistingPages(connection.context)
        clearBrowserExitTimer()
        requestStatus()
        return connection.context
      }
      // 2) Agent 自管浏览器（按设置无头/有头）。
      const session: EdgeSessionRecord | null = await readEdgeSession(userDataPath)
      if (session?.mode === 'agent' && isProcessAlive(session.pid)) {
        // 上一次应用异常退出留下的 headless Edge：它占着 profile 锁且不可见，直接回收。
        killProcess(session.pid)
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 400))
      }
      const executablePath = resolveBrowserExecutable(cfg.executablePath)
      if (!executablePath) throw new BrowserToolError('BROWSER_NOT_INSTALLED', 'Microsoft Edge or Google Chrome was not found. Set an executable path in the browser settings.')
      const profile = profilePath()
      await ensureBrowserAgentProfile(profile)
      const port = await findFreeLoopbackPort()
      const child = spawnAgentEdge(executablePath, buildAgentEdgeArgs({ port, profilePath: profile, headless: cfg.headless }), cfg.headless)
      agentChild = child
      child.once('exit', () => {
        if (agentChild === child) {
          agentChild = null
          browser = null
          context = null
          browserOwner = null
          threadEntries.clear()
          requestStatus()
        }
      })
      try {
        const connection = await connectOverCdp(port)
        setupConnection(connection, 'agent')
        // 浏览器自带的会话恢复若把旧标签带回来，按 last-tabs 对回归属，避免再开一份。
        await adoptExistingPages(connection.context)
      } catch (error) {
        child.kill()
        await waitForExit(child, 2_000)
        const reachable = await probeCdp(port)
        if (!reachable && child.exitCode !== null) {
          throw new BrowserToolError('BROWSER_PROFILE_LOCKED', 'Edge exited before the debugging endpoint became available; the profile may be locked by another browser window.')
        }
        throw new BrowserToolError('BROWSER_START_FAILED', error instanceof Error ? error.message : String(error))
      }
      startedHeadless = cfg.headless
      startedProfile = profile
      if (child.pid) await writeEdgeSession(userDataPath, { mode: 'agent', pid: child.pid, port, startedAt: Date.now() })
      clearBrowserExitTimer()
      requestStatus()
      return context as BrowserContext
    })().finally(() => {
      starting = null
    })
    return starting
  }

  function assertSnapshotFresh(page: Page): void {
    const snap = snapshotEpoch.get(page)
    if (snap === undefined) throw new BrowserToolError('STALE_REF', 'Call browser_snapshot first, then use the [eN] refs it returns.')
    if (snap !== (pageEpoch.get(page) ?? 0)) throw new BrowserToolError('STALE_REF', 'The page changed since the last snapshot. Call browser_snapshot again before acting.')
  }

  async function locatorFor(page: Page, ref: string) {
    assertSnapshotFresh(page)
    if (!/^e\d+$/.test(ref)) throw new BrowserToolError('INVALID_ARGS', 'ref must look like e12 from a browser_snapshot result.')
    const locator = page.locator(`[data-agent-ref="${ref}"]`)
    if ((await locator.count()) === 0) throw new BrowserToolError('STALE_REF', `Ref ${ref} no longer exists. Call browser_snapshot again.`)
    return locator.first()
  }

  async function visibleOnly(locator: Locator): Promise<Locator[]> {
    const matches = await locator.all()
    const visible: Locator[] = []
    for (const match of matches) {
      if (await match.isVisible().catch(() => false)) visible.push(match)
    }
    return visible
  }

  /** ref 失效时的语义兜底：按 role + 可访问名称定位，仅接受唯一可见目标。 */
  async function locatorByRoleAndName(page: Page, role: string, name: string): Promise<Locator> {
    const roleArg = role as Parameters<Page['getByRole']>[0]
    for (const exact of [true, false]) {
      const matches = await visibleOnly(page.getByRole(roleArg, { name, exact }))
      if (matches.length === 1) return matches[0]
      if (matches.length > 1) throw new BrowserToolError('TARGET_NOT_FOUND', `${matches.length} visible ${role} "${name}" elements match; call browser_snapshot and use the [eN] ref.`)
    }
    throw new BrowserToolError('STALE_REF', `Ref is stale and no visible ${role} "${name}" was found. Call browser_snapshot again.`)
  }

  async function guardPage(page: Page, projectPath: string): Promise<void> {
    const url = page.url()
    if (url.startsWith('file:')) {
      const allowed = await isFilePageInsideProject(url, projectPath)
      if (!allowed) {
        await page.goBack({ timeout: 3_000 }).catch(() => undefined)
        throw new BrowserToolError('URL_BLOCKED', 'The page navigated to a local file outside the project; the navigation was reverted.')
      }
      return
    }
    if (!url.startsWith('http')) return
    const decision = evaluateBrowserNavigation(url, config())
    if (!decision.ok) {
      await page.goBack({ timeout: 3_000 }).catch(() => undefined)
      throw new BrowserToolError('URL_BLOCKED', decision.reason)
    }
  }

  async function runAction(threadId: string, projectPath: string, action: (page: Page) => Promise<BrowserToolOutcome>): Promise<BrowserToolOutcome> {
    const startedAt = Date.now()
    const page = await ensureThreadPage(threadId)
    try {
      const outcome = await action(page)
      await guardPage(page, projectPath)
      refreshTitle(page)
      if (outcome.detail === undefined) outcome.detail = `${shortUrl(page.url())} · ${formatDuration(Date.now() - startedAt)}`
      return outcome
    } finally {
      scheduleIdle(threadId)
      requestStatus()
    }
  }

  function mapError(error: unknown): BrowserToolOutcome {
    if (error instanceof BrowserToolError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    if (error instanceof BrowserPathError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    const message = error instanceof Error ? error.message : String(error)
    const isTimeout = error instanceof Error && error.name === 'TimeoutError'
    return { ok: false, code: isTimeout ? 'ACTION_TIMEOUT' : 'ACTION_FAILED', summary: message, error: message }
  }

  async function listTabs(threadId: string): Promise<LocalAgentBrowserTabInfo[]> {
    const entry = getEntry(threadId)
    const tabs: LocalAgentBrowserTabInfo[] = []
    for (const page of entry.pages) {
      if (page.isClosed()) continue
      const id = pageIdByPage.get(page)
      if (!id) continue
      await page
        .title()
        .then((title) => pageTitle.set(page, title.trim().slice(0, 200)))
        .catch(() => undefined)
      tabs.push({ id, threadId, title: pageTitle.get(page) ?? '', url: page.url(), active: entry.activePageId === id })
    }
    return tabs
  }

  async function executeToolInternal(input: BrowserAgentToolInput): Promise<BrowserToolOutcome> {
    const cfg = config()
    if (!cfg.enabled) return { ok: false, code: 'BROWSER_DISABLED', summary: 'The browser is disabled in settings.', error: 'The browser is disabled in settings.' }
    const threadId = input.threadId || input.runId || 'default'
    if (input.projectPath) projectPathByThread.set(threadId, input.projectPath)
    lastActingThreadId = threadId
    const args = input.args ?? {}
    try {
      switch (input.name) {
        case 'browser_navigate': {
          const decision = evaluateBrowserNavigation(readString(args, 'url'), cfg)
          if (!decision.ok) return { ok: false, code: decision.code, summary: decision.reason, error: decision.reason }
          return await runAction(threadId, input.projectPath, async (page) => {
            const response = await page.goto(decision.url.toString(), { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
            await page.waitForTimeout(300)
            return { ok: true, summary: `${(await page.title()).trim() || '(untitled)'} · ${shortUrl(page.url())}`, data: { url: page.url(), title: await page.title(), status: response?.status() ?? null } }
          })
        }
        case 'browser_open_file': {
          const target = await resolveProjectHtmlTarget(input.projectPath, readString(args, 'path'), readString(args, 'hash') || undefined)
          return await runAction(threadId, input.projectPath, async (page) => {
            await page.goto(target.fileUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
            await page.waitForTimeout(200)
            return { ok: true, summary: `Opened ${readString(args, 'path')}`, data: { url: page.url(), title: await page.title(), local: true } }
          })
        }
        case 'browser_snapshot': {
          return await runAction(threadId, input.projectPath, async (page) => {
            const payload = await page.evaluate(collectBrowserSnapshot, 400)
            snapshotEpoch.set(page, pageEpoch.get(page) ?? 0)
            pageTitle.set(page, payload.title)
            const serialized = serializeBrowserSnapshot(payload)
            return {
              ok: true,
              summary: `${serialized.nodeCount} nodes · ${shortUrl(payload.url)}`,
              detail: serialized.text,
              data: { url: payload.url, title: payload.title, nodeCount: serialized.nodeCount, truncated: serialized.truncated },
            }
          })
        }
        case 'browser_click': {
          const ref = readString(args, 'ref')
          const role = readString(args, 'role')
          const name = readString(args, 'name')
          if (!ref && !(role && name)) throw new BrowserToolError('INVALID_ARGS', 'Provide ref, or role and name together')
          return await runAction(threadId, input.projectPath, async (page) => {
            let locator: Locator | null = null
            let refError: BrowserToolError | null = null
            if (ref) {
              try {
                locator = await locatorFor(page, ref)
              } catch (error) {
                if (!(error instanceof BrowserToolError)) throw error
                refError = error
              }
            }
            let fallback = false
            if (!locator) {
              if (role && name) {
                locator = await locatorByRoleAndName(page, role, name)
                fallback = true
              } else if (refError) {
                throw refError
              } else {
                throw new BrowserToolError('INVALID_ARGS', 'ref not found and no role/name fallback was provided')
              }
            }
            const label = (await locator.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 80)
            await locator.click({ timeout: ACTION_TIMEOUT_MS, clickCount: args.doubleClick === true ? 2 : 1 })
            await page.waitForTimeout(150)
            const suffix = fallback ? ` (by ${role} "${name}")` : ''
            return { ok: true, summary: label ? `Clicked "${label}"${suffix}` : `Clicked ${ref || `${role} "${name}"`}${suffix}`, data: { url: page.url(), ref: ref || null, role: role || null, name: name || null, fallback } }
          })
        }
        case 'browser_type': {
          const ref = readString(args, 'ref')
          const text = typeof args.text === 'string' ? args.text : ''
          return await runAction(threadId, input.projectPath, async (page) => {
            const locator = await locatorFor(page, ref)
            await locator.fill(text, { timeout: ACTION_TIMEOUT_MS })
            const submit = readString(args, 'submit')
            if (submit === 'enter') await locator.press('Enter')
            else if (submit === 'click') {
              const submitButton = page.locator('form button[type="submit"], form input[type="submit"]').first()
              if ((await submitButton.count()) > 0) await submitButton.click({ timeout: ACTION_TIMEOUT_MS })
              else await locator.press('Enter')
            }
            return { ok: true, summary: `Typed ${text.length} chars into ${ref}`, data: { url: page.url(), ref, submitted: Boolean(submit) } }
          })
        }
        case 'browser_press_key': {
          const key = readString(args, 'key')
          if (!key) throw new BrowserToolError('INVALID_ARGS', 'key is required')
          return await runAction(threadId, input.projectPath, async (page) => {
            await page.keyboard.press(key)
            await page.waitForTimeout(100)
            return { ok: true, summary: `Pressed ${key}`, data: { url: page.url() } }
          })
        }
        case 'browser_select_option': {
          const ref = readString(args, 'ref')
          const values = Array.isArray(args.values) ? args.values.filter((value): value is string => typeof value === 'string') : []
          if (values.length === 0) throw new BrowserToolError('INVALID_ARGS', 'values is required')
          return await runAction(threadId, input.projectPath, async (page) => {
            const locator = await locatorFor(page, ref)
            const selected = await locator.selectOption(values, { timeout: ACTION_TIMEOUT_MS })
            return { ok: true, summary: `Selected ${selected.join(', ') || values.join(', ')}`, data: { url: page.url(), ref, values } }
          })
        }
        case 'browser_hover': {
          const ref = readString(args, 'ref')
          return await runAction(threadId, input.projectPath, async (page) => {
            const locator = await locatorFor(page, ref)
            await locator.hover({ timeout: ACTION_TIMEOUT_MS })
            await page.waitForTimeout(150)
            return { ok: true, summary: `Hovered ${ref}`, data: { url: page.url() } }
          })
        }
        case 'browser_scroll': {
          const direction = readString(args, 'direction') || 'down'
          const amount = readNumber(args, 'amount', DEFAULT_SCROLL_AMOUNT, 50, 10_000)
          return await runAction(threadId, input.projectPath, async (page) => {
            const delta = direction === 'up' ? -amount : amount
            if (direction === 'top') await page.evaluate(() => window.scrollTo(0, 0))
            else if (direction === 'bottom') await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
            else await page.evaluate((top) => window.scrollBy(0, top), delta)
            await page.waitForTimeout(100)
            return { ok: true, summary: `Scrolled ${direction}`, data: { url: page.url() } }
          })
        }
        case 'browser_wait_for': {
          const text = readString(args, 'text')
          const ref = readString(args, 'ref')
          const loadState = readString(args, 'loadState')
          const timeoutMs = readNumber(args, 'timeoutMs', WAIT_TIMEOUT_MS, 100, MAX_WAIT_TIMEOUT_MS)
          return await runAction(threadId, input.projectPath, async (page) => {
            if (ref) {
              const locator = await locatorFor(page, ref)
              await locator.waitFor({ state: 'visible', timeout: timeoutMs })
              return { ok: true, summary: `${ref} is visible`, data: { url: page.url() } }
            }
            if (text) {
              await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: timeoutMs })
              return { ok: true, summary: `Text appeared: ${text.slice(0, 80)}`, data: { url: page.url() } }
            }
            if (loadState === 'load' || loadState === 'domcontentloaded' || loadState === 'networkidle') {
              await page.waitForLoadState(loadState, { timeout: timeoutMs })
              return { ok: true, summary: `Reached ${loadState}`, data: { url: page.url() } }
            }
            throw new BrowserToolError('INVALID_ARGS', 'Provide text, ref or loadState')
          })
        }
        case 'browser_screenshot': {
          return await runAction(threadId, input.projectPath, async (page) => {
            const ref = readString(args, 'ref')
            const buffer = ref ? await (await locatorFor(page, ref)).screenshot({ timeout: 10_000 }) : await page.screenshot({ fullPage: args.fullPage === true, timeout: 20_000, animations: 'disabled' })
            const image = encodeScreenshot(buffer, cfg)
            const title = pageTitle.get(page) ?? shortUrl(page.url())
            return {
              ok: true,
              summary: `Screenshot ${image.width}×${image.height}`,
              data: { url: page.url(), title, fullPage: args.fullPage === true },
              image: { ...image, label: title || 'page screenshot' },
            }
          })
        }
        case 'browser_tabs': {
          const action = readString(args, 'action') || 'list'
          if (action === 'new') {
            const url = readString(args, 'url')
            const decision = url ? evaluateBrowserNavigation(url, cfg) : null
            if (decision && !decision.ok) return { ok: false, code: decision.code, summary: decision.reason, error: decision.reason }
            const page = await createThreadPage(threadId)
            if (decision?.ok) await page.goto(decision.url.toString(), { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
            return { ok: true, summary: decision?.ok ? `Opened tab ${shortUrl(page.url())}` : 'Opened a new tab', data: { url: page.url(), tabs: await listTabs(threadId) } }
          }
          if (action === 'select' || action === 'close') {
            const tabId = readString(args, 'tabId')
            const entry = getEntry(threadId)
            const page = entry.pages.find((item) => pageIdByPage.get(item) === tabId && !item.isClosed())
            if (!page) return { ok: false, code: 'TAB_NOT_FOUND', summary: `Tab ${tabId || '(missing tabId)'} was not found.`, error: 'Tab not found.' }
            if (action === 'select') {
              entry.activePageId = tabId
              await page.bringToFront().catch(() => undefined)
              return { ok: true, summary: `Switched to ${pageTitle.get(page) ?? shortUrl(page.url())}`, data: { url: page.url(), tabs: await listTabs(threadId) } }
            }
            await page.close().catch(() => undefined)
            return { ok: true, summary: 'Tab closed', data: { tabs: await listTabs(threadId) } }
          }
          const tabs = await listTabs(threadId)
          return { ok: true, summary: `${tabs.length} tab(s)`, detail: tabs.map((tab) => `${tab.active ? '*' : ' '} ${tab.id} · ${tab.title || '(untitled)'} · ${shortUrl(tab.url)}`).join('\n'), data: { tabs } }
        }
        case 'browser_close': {
          const closed = await closeThreadPages(threadId)
          return { ok: true, summary: closed > 0 ? `Closed ${closed} tab(s)` : 'No tabs to close', data: { closed } }
        }
        case 'browser_eval':
          return { ok: false, code: 'EVAL_DISABLED', summary: 'browser_eval is reserved and not enabled.', error: 'browser_eval is reserved and not enabled.' }
        case 'browser_download':
          return { ok: false, code: 'DOWNLOAD_BLOCKED', summary: 'Downloads are blocked in this version.', error: 'Downloads are blocked in this version.' }
        default:
          return { ok: false, code: 'ACTION_FAILED', summary: `Unknown browser tool: ${input.name}`, error: `Unknown browser tool: ${input.name}` }
      }
    } catch (error) {
      return mapError(error)
    } finally {
      scheduleIdle(threadId)
      requestStatus()
    }
  }

  /** 浏览器操作统一串行：工具调用与用户打开/关闭窗口互斥，先到的先完成，后来者排队。 */
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queueTail.then(task, task)
    queueTail = run.catch(() => undefined)
    return run
  }

  function executeTool(input: BrowserAgentToolInput): Promise<BrowserToolOutcome> {
    return enqueue(() => executeToolInternal(input))
  }

  async function focusAgentWindow(): Promise<boolean> {
    const page = (lastActingThreadId ? activePageFor(lastActingThreadId) : null) ?? [...pagesById.values()].find((item) => !item.isClosed())
    if (!page) return false
    try {
      await page.bringToFront()
      return true
    } catch {
      return false
    }
  }

  function closeAgentBrowser(): Promise<boolean> {
    return enqueue(async () => {
      if (browserOwner === 'user' || isUserBrowserAlive()) return await closeStandaloneInternal()
      await stopAgentBrowser()
      return true
    })
  }

  /**
   * 打开用户共享窗口（永远有头、带 CDP）。Agent 正在无头运行时直接把标签迁移过来继续工作；
   * 标签按 URL 重开（页面状态重建），会话归属与当前标签保持不变。
   */
  function openStandalone(): Promise<LocalAgentBrowserOperationResult> {
    // 排队等 Agent 当前动作结束；打开期间 Agent 的新工具调用会排在它后面。
    return enqueue(() => openStandaloneInternal())
  }

  async function openStandaloneInternal(): Promise<LocalAgentBrowserOperationResult> {
    await initialized
    if (isUserBrowserAlive()) return { ok: true, message: 'already-open' }
    const cfg = config()
    const executablePath = resolveBrowserExecutable(cfg.executablePath)
    if (!executablePath) return { ok: false, errorCode: 'BROWSER_NOT_INSTALLED', message: 'Microsoft Edge or Google Chrome was not found.' }
    const userDataPath = deps.getUserDataPath()
    const profile = profilePath()
    await ensureBrowserAgentProfile(profile)
    const captured = captureTabsSnapshot()
    const toRestore = captured.length > 0 ? captured : await readLastTabs(userDataPath)
    if (browser || agentChild) {
      await persistCurrentTabs()
      await stopAgentBrowser()
      // 等 Chromium 释放 profile 的单实例锁，避免窗口被转发进正在退出的进程。
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 400))
    }
    const port = await findFreeLoopbackPort()
    const child = spawnAgentEdge(executablePath, buildAgentEdgeArgs({ port, profilePath: profile, headless: false }), false)
    userBrowserPid = child.pid
    userBrowserPort = port
    child.once('exit', () => {
      if (userBrowserPid === child.pid) {
        userBrowserPid = undefined
        userBrowserPort = null
        void clearEdgeSession(deps.getUserDataPath())
        requestStatus()
      }
    })
    if (child.pid) await writeEdgeSession(userDataPath, { mode: 'user', pid: child.pid, port, startedAt: Date.now() })
    try {
      const connection = await connectOverCdp(port)
      setupConnection(connection, 'user')
      // 先让浏览器把自带会话恢复出来，再按 URL 归位已有标签，最后只补缺失的。
      await waitForRestoredPages(connection.context)
      await adoptExistingPages(connection.context)
      await restoreTabs(connection.context, toRestore)
      requestStatus()
      return { ok: true }
    } catch (error) {
      if (child.pid) killProcess(child.pid)
      userBrowserPid = undefined
      userBrowserPort = null
      await clearEdgeSession(userDataPath)
      return { ok: false, errorCode: 'BROWSER_START_FAILED', message: error instanceof Error ? error.message : String(error) }
    }
  }

  function closeStandalone(): Promise<boolean> {
    return enqueue(() => closeStandaloneInternal())
  }

  async function closeStandaloneInternal(): Promise<boolean> {
    if (!isUserBrowserAlive() && browserOwner !== 'user') return false
    await persistCurrentTabs()
    const pid = userBrowserPid
    const current = browser
    userBrowserPid = undefined
    userBrowserPort = null
    browser = null
    context = null
    browserOwner = null
    for (const entry of threadEntries.values()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer)
    }
    threadEntries.clear()
    if (current?.isConnected()) await current.close().catch(() => undefined)
    if (pid) {
      killProcess(pid)
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
    }
    await clearEdgeSession(deps.getUserDataPath())
    requestStatus()
    return true
  }

  async function testConnection(): Promise<LocalAgentBrowserTestResult> {
    const cfg = config()
    const executablePath = resolveBrowserExecutable(cfg.executablePath)
    if (!executablePath) return { ok: false, errorCode: 'BROWSER_NOT_INSTALLED', message: 'Microsoft Edge or Google Chrome was not found.', profilePath: profilePath() }
    try {
      await ensureContext()
      return { ok: true, executablePath, profilePath: profilePath() }
    } catch (error) {
      const mapped = mapError(error)
      return { ok: false, errorCode: mapped.code === 'INVALID_ARGS' ? 'BROWSER_START_FAILED' : mapped.code, message: mapped.error, executablePath, profilePath: profilePath() }
    }
  }

  async function cleanupOnQuit(): Promise<void> {
    clearBrowserExitTimer()
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = null
    if (tabsPersistTimer) clearTimeout(tabsPersistTimer)
    tabsPersistTimer = null
    // 用户共享窗口保持打开：应用退出只断开 CDP，下次启动按 session.json 重新接管。
    if (browserOwner === 'user' || isUserBrowserAlive()) {
      await persistCurrentTabs()
      return
    }
    if (browser || agentChild) await stopAgentBrowser()
  }

  initialized = (async () => {
    const session = await readEdgeSession(deps.getUserDataPath())
    if (session?.mode !== 'user') return
    if (isProcessAlive(session.pid) && session.port && (await probeCdp(session.port))) {
      userBrowserPid = session.pid
      userBrowserPort = session.port
      requestStatus()
      return
    }
    if (isProcessAlive(session.pid)) killProcess(session.pid)
    await clearEdgeSession(deps.getUserDataPath())
  })()

  return {
    executeTool,
    getStatus,
    focusAgentWindow,
    closeAgentBrowser,
    openStandalone,
    closeStandalone,
    testConnection,
    cleanupOnQuit,
  }
}

export type BrowserAgentService = ReturnType<typeof createBrowserAgentService>
