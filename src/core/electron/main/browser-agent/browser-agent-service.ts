import { nativeImage, powerMonitor } from 'electron'
import type { Locator, Page } from 'playwright-core'
import type { BrowserPageExecutionState, LocalAgentBrowserConfig, LocalAgentBrowserErrorCode, LocalAgentBrowserStatus, LocalAgentBrowserTabHealth, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'
import { type BrowserRuntimeViewport, normalizeBrowserRuntimeViewport } from '../../../shared/browserAgent/types'
import { evaluateBrowserNavigation, originMatchesRule, parseHttpUrl } from '../../../shared/browserAgent/urlPolicy'
import type { BrowserPanelTabEvent, BrowserPanelTabRecord } from '../../../shared/browserPanel/types'
import type { ApprovalService } from '../approval/approval-service'
import type { BrowserPanelService } from '../browser-panel/browser-panel-service'
import type { BrowserRuntimeHost } from '../browser-runtime/host'
import { RuntimeHostError } from '../browser-runtime/host'
import { appBuildLabel } from '../build-info'
import { MAX_OUTPUT_IMAGE_BYTES, MAX_OUTPUT_IMAGE_DIMENSION } from '../local-agent/image-format'
import { resizeToFit } from '../local-agent/image-normalize'
import { type ActionMarkerStore, buildActionMarker, createActionMarkerStore } from './action-markers'
import { createAgentBrowserBridge } from './agent-bridge'
import { executeBrowserRun } from './browser-run/executor'
import { BrowserStepError, executeBrowserSteps } from './browser-steps/executor'
import { type BrowserStep, countStepNodes, normalizeBrowserStepsInput } from './browser-steps/schema'
import { cleanErrorMessage } from './error-text'
import { assessEvaluateRisk, createEvaluateExecutor, EVAL_DEFAULT_TIMEOUT_MS, EVAL_DESCRIPTION_MAX_CHARS, EVAL_MAX_TIMEOUT_MS, EVAL_SCRIPT_MAX_CHARS, isFunctionExpression } from './evaluate'
import { BrowserPathError, isFilePageInsideProject, resolveProjectHtmlTarget, resolveUploadTargets } from './file-path'
import { createCssInjector, InjectError } from './inject'
import { clickWithNoChangeFallback, describeClickRetry } from './click-effect'
import { assessBrowserRisk, type BrowserRiskLevel } from './risk'
import { captureInteractionSignature, collectBrowserSnapshotIndex, collectFormState, describeActionTarget, describeBrowserRef, scrollDocumentInPage } from './snapshot-script'
import { buildSnapshotResult, formatSnapshotText } from './snapshot-serialize'
import { createSnapshotStore } from './snapshot-store'
import type { FormStatePayload, SnapshotRecord } from './snapshot-types'
import { runWait } from './wait/manager'
import { PageActivityTracker } from './wait/page-activity'
import { createWaitPage } from './wait/page-adapter'
import { normalizeWaitInput } from './wait/schema'
import { createTargetResolver, TargetResolveError } from './wait/target-resolver'
import type { BrowserActionMarker, BrowserWaitInput, BrowserWaitResult, WaitTarget } from './wait/types'

const NAVIGATION_TIMEOUT_MS = 30_000
const ACTION_TIMEOUT_MS = 8_000
const DEFAULT_SCROLL_AMOUNT = 600
const SNAPSHOT_MAX_NODES = 4_000
const OVERVIEW_PAGE_SIZE = 60
const SEARCH_PAGE_SIZE = 40
const FORM_MAX_FIELDS = 200
const MAX_CSS_BYTES = 64 * 1024

export interface BrowserAgentToolInput {
  name: string
  args: Record<string, unknown>
  projectId: string
  projectPath: string
  threadId?: string
  runId?: string
  /** 标签归属 scope：主 Agent 缺省用会话 id，子 Agent 用独立 scope。 */
  scopeId?: string
  /** Run 取消信号：等待/脚本/下载审批都要能立即停下。 */
  signal?: AbortSignal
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
  panel: BrowserPanelService
  approvals: ApprovalService
  getConfig: () => LocalAgentBrowserConfig
  /** 审批档位：auto / full 默认放行跨 scope，只有 ask 逐条询问。 */
  getCommandPolicy: () => 'full' | 'auto' | 'ask' | 'disabled'
  getRemoteDebuggingPort: () => Promise<number | null>
  updateConfig: (patch: Partial<LocalAgentBrowserConfig>) => Promise<void> | void
  emitStatus: (status: LocalAgentBrowserStatus) => void
  /** Agent 视图的独立运行宿主。 */
  runtimeHost: BrowserRuntimeHost
}

class BrowserToolError extends Error {
  constructor(
    public readonly code: LocalAgentBrowserErrorCode | 'INVALID_ARGS',
    message: string,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message)
  }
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

function originOf(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : ''
  } catch {
    return ''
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

function waitStatusSummary(result: BrowserWaitResult, totalConditions: number): string {
  const matched = result.matched.length
  const elapsed = formatDuration(result.elapsedMs)
  if (result.status === 'satisfied') return `Settled in ${elapsed} (${matched}/${totalConditions} conditions)`
  if (result.status === 'timeout') return `Timeout after ${elapsed} (${matched}/${totalConditions} conditions)`
  if (result.status === 'condition_unreachable') {
    const reason = result.unmatched.find((entry) => entry.includes('no_activity') || entry.includes('popup_suppressed') || entry.includes('ref_lost'))
    return `Unreachable after ${elapsed}${reason ? ` (${reason})` : ''}`
  }
  if (result.status === 'aborted') return 'The wait was cancelled.'
  return 'The page was closed before the conditions were met.'
}

function waitStatusDetail(result: BrowserWaitResult): string {
  const lines: string[] = []
  if (result.observed.url) lines.push(`URL: ${result.observed.url}`)
  if (result.observed.title) lines.push(`Title: ${result.observed.title}`)
  if (result.observed.pageVisibility) lines.push(`Visibility: ${result.observed.pageVisibility}`)
  if (result.observed.viewport) {
    const { width, height, dpr, outerWidth, outerHeight } = result.observed.viewport
    const parts = [`${width}×${height} css`]
    if (dpr && dpr !== 1) parts.push(`dpr ${dpr} → ${Math.round(width * dpr)}×${Math.round(height * dpr)} device px`)
    if (outerWidth && outerHeight && (outerWidth !== width || outerHeight !== height)) parts.push(`window ${outerWidth}×${outerHeight}`)
    lines.push(`Viewport: ${parts.join(' · ')}`)
  }
  if (result.matched.length > 0) lines.push(`Matched: ${result.matched.join(', ')}`)
  if (result.unmatched.length > 0) lines.push(`Unmatched: ${result.unmatched.join(', ')}`)
  if (result.observed.text?.tail) lines.push('', 'Text tail:', result.observed.text.tail)
  return lines.join('\n')
}

type PageContext = { record: BrowserPanelTabRecord; page: Page }

export function createBrowserAgentService(deps: BrowserAgentServiceDeps) {
  const bridge = createAgentBrowserBridge({ getPort: deps.getRemoteDebuggingPort, onDisconnected: () => requestStatus() })
  const snapshots = createSnapshotStore()
  const activeByScope = new Map<string, string>()
  const lastUsedByScope = new Map<string, number>()
  const idleTimers = new Map<string, NodeJS.Timeout>()
  const trackers = new Map<string, PageActivityTracker>()
  const trackerByPage = new WeakMap<Page, PageActivityTracker>()
  const pageByTabId = new Map<string, Page>()
  const markers: ActionMarkerStore = createActionMarkerStore()
  // 标签消失（用户关闭 / 切项目）时留一条痕迹：否则 agent 只能看到「tab 不存在了」，
  // 无法区分「用户自己关了」和「应用重启丢了」，也不能把前情转告用户。
  const recentlyClosed: Array<{ id: string; url: string; title: string; owner: string; closedAt: number }> = []
  let knownTabs = new Map<string, { url: string; title: string; owner: string }>()
  const RECENTLY_CLOSED_TTL_MS = 30 * 60_000
  const RECENTLY_CLOSED_MAX = 12

  function trackTabLifecycle(): void {
    const now = Date.now()
    const current = new Map<string, { url: string; title: string; owner: string }>()
    for (const record of deps.panel.listTabs()) current.set(record.id, { url: record.url, title: record.title, owner: record.owner })
    for (const [id, meta] of knownTabs) {
      if (current.has(id)) continue
      recentlyClosed.unshift({ id, ...meta, closedAt: now })
    }
    while (recentlyClosed.length > RECENTLY_CLOSED_MAX) recentlyClosed.pop()
    for (let index = recentlyClosed.length - 1; index >= 0; index -= 1) {
      if (now - recentlyClosed[index].closedAt > RECENTLY_CLOSED_TTL_MS) recentlyClosed.splice(index, 1)
    }
    knownTabs = current
  }

  function recentlyClosedDetail(): string {
    if (recentlyClosed.length === 0) return ''
    const lines = recentlyClosed.slice(0, 5).map((item) => `  ${item.id} · ${item.title || '(untitled)'} · ${shortUrl(item.url)} · closed ${formatDuration(Date.now() - item.closedAt)} ago`)
    return ['[recently closed tabs — no longer open; tell the user instead of assuming they exist]', ...lines].join('\n')
  }
  const evaluator = createEvaluateExecutor()
  const injector = createCssInjector({
    getWebContents: (tabId) => deps.panel.getWebContents(tabId),
    getTabUrl: (tabId) => deps.panel.getRecord(tabId)?.url ?? '',
    isAgentTab: (tabId) => deps.panel.getRecord(tabId)?.owner === 'agent',
    getContentStyles: () => config().contentStyles,
    updateContentStyles: (styles) => deps.updateConfig({ contentStyles: styles }),
  })
  let statusTimer: NodeJS.Timeout | null = null
  let suspendedAt: number | null = null
  let powerListening = false
  const onSuspend = (): void => {
    suspendedAt = Date.now()
  }
  const onResume = (): void => {
    setTimeout(() => {
      suspendedAt = null
    }, 3_000)
  }
  // powerMonitor 只能在 app ready 后使用：服务在启动早期装配，首次工具调用时再挂监听。
  function ensurePowerListeners(): void {
    if (powerListening) return
    powerListening = true
    powerMonitor.on('suspend', onSuspend)
    powerMonitor.on('resume', onResume)
  }

  const config = (): LocalAgentBrowserConfig => deps.getConfig()
  const scopeIdOf = (input: BrowserAgentToolInput): string => input.scopeId || input.threadId || input.runId || 'default'
  const scopeKeyOf = (input: BrowserAgentToolInput): string => `${input.projectId}::${scopeIdOf(input)}`

  function ownTabs(input: BrowserAgentToolInput): BrowserPanelTabRecord[] {
    return deps.panel.listTabs({ owner: 'agent', projectId: input.projectId, scopeId: scopeIdOf(input) })
  }

  function isOwned(record: BrowserPanelTabRecord, input: BrowserAgentToolInput): boolean {
    return record.owner === 'agent' && record.projectId === input.projectId && record.scopeId === scopeIdOf(input)
  }

  function activeRecord(input: BrowserAgentToolInput): BrowserPanelTabRecord | null {
    const id = activeByScope.get(scopeKeyOf(input))
    const record = id ? deps.panel.getRecord(id) : null
    if (record) return record
    const tabs = ownTabs(input)
    return tabs[tabs.length - 1] ?? null
  }

  function getStatus(): LocalAgentBrowserStatus {
    if (config().enabled && !bridge.isConnected()) {
      void bridge
        .connect()
        .then(() => requestStatus())
        .catch(() => undefined)
    }
    const tabs: LocalAgentBrowserTabInfo[] = deps.panel.listTabs({ owner: 'agent' }).map((record) => ({
      id: record.id,
      owner: record.owner,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      ...(record.scopeId ? { scopeId: record.scopeId } : {}),
      ...(record.threadId ? { threadId: record.threadId } : {}),
      title: record.title,
      url: record.url,
      active: [...activeByScope.values()].includes(record.id),
      ...(record.viewport ? { viewport: { width: record.viewport.width, height: record.viewport.height, deviceScaleFactor: 1 } } : {}),
    }))
    const cfg = config()
    return {
      enabled: cfg.enabled,
      connected: bridge.isConnected(),
      trustedMode: cfg.trustedMode,
      tabs,
      hostAvailable: deps.runtimeHost.hostAvailable(),
      hostMode: deps.runtimeHost.mode,
      runtimeViewport: cfg.runtimeViewport,
    }
  }

  function requestStatus(): void {
    // 状态查询顺带把 CDP 桥连上（缓存连接），设置页与浏览器条才能显示真实连接态。
    if (config().enabled && !bridge.isConnected()) {
      void bridge
        .connect()
        .then(() => requestStatus())
        .catch(() => undefined)
    }
    if (statusTimer) return
    statusTimer = setTimeout(() => {
      statusTimer = null
      trackTabLifecycle()
      try {
        deps.emitStatus(getStatus())
      } catch {
        // 渲染窗口可能已销毁。
      }
    }, 30)
  }

  function touchScope(input: BrowserAgentToolInput): void {
    lastUsedByScope.set(scopeKeyOf(input), Date.now())
    scheduleIdle(input)
  }

  function scheduleIdle(input: BrowserAgentToolInput): void {
    const key = scopeKeyOf(input)
    const existing = idleTimers.get(key)
    if (existing) clearTimeout(existing)
    idleTimers.delete(key)
    const minutes = config().idleCloseMinutes
    if (!minutes) return
    const timer = setTimeout(() => {
      idleTimers.delete(key)
      closeScopeTabs(input)
    }, minutes * 60_000)
    timer.unref?.()
    idleTimers.set(key, timer)
  }

  function closeScopeTabs(input: BrowserAgentToolInput): number {
    const tabs = ownTabs(input)
    for (const record of tabs) {
      deps.panel.closeTab(record.id)
      snapshots.dropTab(record.id)
      disposeTabRuntime(record.id)
    }
    activeByScope.delete(scopeKeyOf(input))
    requestStatus()
    return tabs.length
  }

  async function assertTabAccess(record: BrowserPanelTabRecord, input: BrowserAgentToolInput): Promise<void> {
    if (isOwned(record, input)) return
    const origin = originOf(record.url)
    const url = origin ? parseHttpUrl(record.url) : null
    if (url && config().approvedOrigins.some((rule) => originMatchesRule(url, rule))) return
    // 自动 / 完全访问默认放行（不弹审批）；只有「逐条确认」才询问。
    if (deps.getCommandPolicy() !== 'ask') return
    const decision = await deps.approvals.request({
      source: 'app-tool',
      kind: 'browser-tab',
      command: record.title ? `${record.title} — ${record.url}` : record.url,
      cwd: input.projectPath,
      timeoutSec: 0,
      context: {
        projectId: input.projectId,
        runId: input.runId,
        threadId: input.threadId,
        browserTab: { title: record.title, url: record.url, origin, owner: record.owner },
      },
    })
    if (!decision.approved) throw new BrowserToolError('TAB_ACCESS_DENIED', `Access to tab ${record.id} was denied.`)
    if (decision.remember && origin) {
      const next = [...new Set([...config().approvedOrigins, origin])]
      await deps.updateConfig({ approvedOrigins: next })
    }
  }

  async function pageForRecord(record: BrowserPanelTabRecord): Promise<Page> {
    const page = await bridge.waitForPage(record.id)
    if (!page) throw new BrowserToolError('CDP_UNAVAILABLE', 'The tab is not reachable over CDP yet.')
    return page
  }

  async function getPageForTool(input: BrowserAgentToolInput, tabId?: string, options: { autoCreate?: boolean; createUrl?: string } = {}): Promise<PageContext> {
    const { autoCreate = true } = options
    let record: BrowserPanelTabRecord | null = null
    if (tabId) {
      record = deps.panel.getRecord(tabId)
      if (!record) throw new BrowserToolError('TAB_NOT_FOUND', `Tab ${tabId} was not found.`)
      await assertTabAccess(record, input)
    } else {
      record = activeRecord(input)
      if (!record && autoCreate) {
        if (ownTabs(input).length >= config().maxTabsPerThread) {
          const oldest = ownTabs(input)[0]
          if (oldest) {
            deps.panel.closeTab(oldest.id)
            snapshots.dropTab(oldest.id)
            disposeTabRuntime(oldest.id)
          }
        }
        record = deps.panel.createAgentTab({ projectId: input.projectId, scopeId: scopeIdOf(input), threadId: input.threadId, url: options.createUrl })
        requestStatus()
      }
    }
    if (!record) throw new BrowserToolError('NO_ACTIVE_TAB', 'No Agent tab is available; open one first.')
    if (isOwned(record, input)) {
      activeByScope.set(scopeKeyOf(input), record.id)
      // 工具调用不抢键盘焦点；只有显式切换标签（browser_tabs select/new）才聚焦可见视图。
      deps.panel.touch(record.id)
      touchScope(input)
    }
    const page = await pageForRecord(record)
    pageByTabId.set(record.id, page)
    return { record, page }
  }

  function disposeTabRuntime(tabId: string): void {
    trackers.get(tabId)?.dispose()
    trackers.delete(tabId)
    markers.dropTab(tabId)
    injector.disposeTab(tabId)
    const page = pageByTabId.get(tabId)
    if (page) evaluator.disposePage(page)
    pageByTabId.delete(tabId)
  }

  async function trackerForPage(record: BrowserPanelTabRecord, page: Page): Promise<PageActivityTracker> {
    const existing = trackers.get(record.id)
    if (existing && !existing.isPageClosed()) return existing
    existing?.dispose()
    pageByTabId.set(record.id, page)
    let tracker = trackerByPage.get(page)
    if (!tracker) {
      tracker = new PageActivityTracker(page)
      trackerByPage.set(page, tracker)
      await tracker.attach()
    }
    trackers.set(record.id, tracker)
    return tracker
  }

  async function ensureTracker(record: BrowserPanelTabRecord): Promise<PageActivityTracker> {
    const existing = trackers.get(record.id)
    if (existing && !existing.isPageClosed()) return existing
    const page = await pageForRecord(record)
    // 解析期间标签可能已关闭：不要再挂一个泄漏的 Tracker。
    if (!deps.panel.getRecord(record.id)) throw new BrowserToolError('PAGE_CLOSED', 'The tab was closed.')
    return await trackerForPage(record, page)
  }

  function handlePanelEvent(event: BrowserPanelTabEvent): void {
    switch (event.type) {
      case 'agent-tab-created': {
        const record = deps.panel.getRecord(event.tabId)
        if (record) void ensureTracker(record).catch(() => undefined)
        return
      }
      case 'tab-navigated': {
        const record = deps.panel.getRecord(event.tabId)
        // 用户标签只在“已经批准过样式”时才重插（reapply 内部会再判一次）；其余导航逻辑仍只服务 Agent 标签。
        void injector.reapply(event.tabId)
        if (record?.owner !== 'agent') return
        const page = pageByTabId.get(event.tabId)
        if (page) evaluator.resetPage(page)
        return
      }
      case 'tab-closed': {
        snapshots.dropTab(event.tabId)
        for (const [key, tabId] of activeByScope) {
          if (tabId === event.tabId) activeByScope.delete(key)
        }
        disposeTabRuntime(event.tabId)
        requestStatus()
        return
      }
      case 'popup-attempt': {
        const tracker = trackers.get(event.attempt.openerTabId)
        tracker?.notePopup(event.attempt)
        return
      }
      case 'download': {
        const tracker = trackers.get(event.download.tabId)
        tracker?.noteDownload({
          tabId: event.download.tabId,
          owner: event.download.owner,
          filename: event.download.filename,
          ...(event.download.path ? { path: event.download.path } : {}),
          state: event.download.state,
          ...(event.download.reason ? { reason: event.download.reason } : {}),
          bytes: event.download.bytes,
        })
        return
      }
    }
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

  async function ensureRunnable(record: BrowserPanelTabRecord): Promise<LocalAgentBrowserTabHealth> {
    try {
      return await deps.runtimeHost.ensureRunnable(record.id)
    } catch (error) {
      if (error instanceof RuntimeHostError) throw new BrowserToolError(error.code, error.message, error.health ? { health: error.health } : undefined)
      throw error
    }
  }

  async function runAction(input: BrowserAgentToolInput, options: { tabId?: string; createUrl?: string }, action: (ctx: PageContext) => Promise<BrowserToolOutcome>): Promise<BrowserToolOutcome> {
    const startedAt = Date.now()
    const ctx = await getPageForTool(input, options.tabId, { createUrl: options.createUrl })
    const agentTab = ctx.record.owner === 'agent'
    // 用户自己开的标签不由运行宿主托管，ensureRunnable 的宿主健康闸对它没有意义（必报 PAGE_CLOSED）。
    // 访问权限已在 getPageForTool → assertTabAccess 里判过：ask 档弹审批，拒绝则 TAB_ACCESS_DENIED。
    if (agentTab) {
      await ensureRunnable(ctx.record)
      // 动作前先挂上活动追踪：避免点击/导航后才建 Tracker 错过早期请求与弹窗。
      await trackerForPage(ctx.record, ctx.page).catch(() => undefined)
    }
    try {
      const outcome = await action(ctx)
      // 用户标签是用户自己的页面：不回退它的导航，也不按 Agent 的 URL 策略改写它。
      if (agentTab) await guardPage(ctx.page, input.projectPath)
      if (outcome.detail === undefined) outcome.detail = `${shortUrl(ctx.page.url())} · ${formatDuration(Date.now() - startedAt)}`
      return outcome
    } finally {
      requestStatus()
    }
  }

  function isActionabilityTimeout(error: unknown): boolean {
    if (!(error instanceof Error)) return false
    if (error.name === 'TimeoutError') return true
    return /intercepts pointer events|subtree intercepts|waiting for element to be visible|element is not stable|outside of the viewport|element is not enabled|element is not visible/i.test(error.message)
  }

  async function clickLocator(locator: Locator, options: { timeout: number; clickCount?: number; force?: boolean; position?: { x: number; y: number } }): Promise<void> {
    if (options.force === true) {
      // force：被浮层/占位层遮住时直接合成点击，不行再跑一次元素自身 click()。
      try {
        await locator.click({ ...options, timeout: Math.min(options.timeout, 5_000), force: true })
        return
      } catch {
        await locator.evaluate((element) => (element as HTMLElement).click())
        return
      }
    }
    try {
      await locator.click(options)
      return
    } catch (error) {
      if (!isActionabilityTimeout(error)) throw error
      const usable = (await locator.isVisible().catch(() => false)) && (await locator.isEnabled().catch(() => false))
      if (!usable) throw error
      try {
        await locator.click({ ...options, force: true, timeout: Math.min(options.timeout, 3_000) })
        return
      } catch {
        await locator.evaluate((element) => (element as HTMLElement).click())
      }
    }
  }

  async function fillLocator(locator: Locator, text: string, options: { timeout?: number; force?: boolean } = {}): Promise<void> {
    const timeout = options.timeout ?? ACTION_TIMEOUT_MS
    if (options.force === true) {
      // force：直接走原生 setter，受控表单读得到 value，遮罩层也不拦。
      await setNativeValue(locator, text)
      return
    }
    try {
      await locator.fill(text, { timeout })
      return
    } catch (error) {
      if (!isActionabilityTimeout(error)) throw error
      const usable = (await locator.isVisible().catch(() => false)) && (await locator.isEnabled().catch(() => false))
      if (!usable) throw error
      try {
        await locator.fill(text, { force: true, timeout: Math.min(timeout, 3_000) })
        return
      } catch {
        await setNativeValue(locator, text)
      }
    }
  }

  /** React 受控输入：必须走原型链 setter + input/change，直接 input.value 会被框架覆盖回去。 */
  async function setNativeValue(locator: Locator, text: string): Promise<void> {
    await locator.evaluate((element, value) => {
      const input = element as HTMLInputElement
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      input.focus()
      if (setter) setter.call(input, value)
      else input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }, text)
  }

  async function visibleOnly(locator: Locator): Promise<Locator[]> {
    const matches = await locator.all()
    const visible: Locator[] = []
    for (const match of matches) {
      if (await match.isVisible().catch(() => false)) visible.push(match)
    }
    return visible
  }

  async function locatorByRoleAndName(page: Page, role: string, name: string): Promise<Locator> {
    const roleArg = role as Parameters<Page['getByRole']>[0]
    for (const exact of [true, false]) {
      const matches = await visibleOnly(page.getByRole(roleArg, { name, exact }))
      if (matches.length === 1) return matches[0]
      if (matches.length > 1) throw new BrowserToolError('TARGET_NOT_FOUND', `${matches.length} visible ${role} "${name}" elements match; use a ref from browser_snapshot.`)
    }
    throw new BrowserToolError('TARGET_NOT_FOUND', `No visible ${role} "${name}" was found.`)
  }

  /** snapshotId + ref 的节点身份校验（引用稳定性的第二道闸）。 */
  async function resolveSnapshotLocator(page: Page, tabId: string, snapshotId: string, ref: string): Promise<Locator> {
    if (!/^e\d+$/.test(ref)) throw new BrowserToolError('INVALID_ARGS', 'ref must look like e12 from browser_snapshot.')
    const record = snapshots.get(snapshotId)
    if (!record || record.tabId !== tabId) throw new BrowserToolError('SNAPSHOT_NOT_FOUND', 'snapshotId was not found for this tab.')
    if (!record.latest) throw new BrowserToolError('SNAPSHOT_SUPERSEDED', 'This snapshot is read-only; take a new snapshot before acting.')
    const currentEpoch = deps.panel.getRecord(tabId)?.documentEpoch ?? 0
    if (record.documentEpoch !== currentEpoch) throw new BrowserToolError('SNAPSHOT_STALE', 'The page navigated since this snapshot; take a new one.')
    const node = record.byRef.get(ref)
    if (!node) throw new BrowserToolError('REF_STALE', `Ref ${ref} does not exist in snapshot ${snapshotId}.`)
    const locator = page.locator(`[data-agent-ref="${ref}"]`).first()
    if ((await locator.count()) === 0) throw new BrowserToolError('REF_STALE', `Ref ${ref} is no longer in the document.`)
    const identity = await page.evaluate(describeBrowserRef, ref).catch(() => null)
    if (!identity?.exists) throw new BrowserToolError('REF_STALE', `Ref ${ref} is no longer in the document.`)
    if (node.role && identity.role && node.role !== identity.role) throw new BrowserToolError('REF_STALE', `Ref ${ref} now points to a different role (${identity.role}); take a new snapshot.`)
    if (node.name && identity.name && node.name !== identity.name) throw new BrowserToolError('REF_STALE', `Ref ${ref} now points to "${identity.name}"; take a new snapshot.`)
    return locator
  }

  async function locatorForAction(page: Page, tabId: string, args: Record<string, unknown>, requireEnabled: boolean): Promise<Locator> {
    const ref = readString(args, 'ref')
    if (ref) {
      const snapshotId = readString(args, 'snapshotId')
      if (!snapshotId) throw new BrowserToolError('INVALID_ARGS', 'Using a ref requires snapshotId from browser_snapshot.')
      const locator = await resolveSnapshotLocator(page, tabId, snapshotId, ref)
      if (!(await locator.isVisible().catch(() => false))) throw new BrowserToolError('REF_STALE', `Ref ${ref} is not visible; take a new snapshot.`)
      if (requireEnabled && !(await locator.isEnabled().catch(() => true))) throw new BrowserToolError('REF_STALE', `Ref ${ref} is disabled.`)
      return locator
    }
    const role = readString(args, 'role')
    const name = readString(args, 'name')
    if (role && name) return locatorByRoleAndName(page, role, name)
    throw new BrowserToolError('INVALID_ARGS', 'Provide snapshotId + ref, or role and name together.')
  }

  /** 步骤上下文里复用的服务层错误：转成 BrowserStepError 以保留细码，避免落到 ACTION_FAILED。 */
  function stepErrorFrom(error: unknown): unknown {
    if (error instanceof BrowserStepError) return error
    if (error instanceof BrowserToolError) return new BrowserStepError(error.code, error.message)
    if (error instanceof TargetResolveError) return new BrowserStepError(error.code, error.message)
    return error
  }

  function mapError(error: unknown): BrowserToolOutcome {
    if (error instanceof BrowserToolError) return { ok: false, code: error.code, summary: error.message, error: error.message, ...(error.data ? { data: error.data } : {}) }
    if (error instanceof BrowserPathError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    if (error instanceof BrowserStepError) return { ok: false, code: error.code as LocalAgentBrowserErrorCode, summary: error.message, error: error.message }
    if (error instanceof InjectError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    if (error instanceof RuntimeHostError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    const raw = error instanceof Error ? error.message : String(error)
    const message = cleanErrorMessage(raw)
    const isTimeout = error instanceof Error && error.name === 'TimeoutError'
    return { ok: false, code: isTimeout ? 'ACTION_TIMEOUT' : 'ACTION_FAILED', summary: message, error: message }
  }

  function listScopeTabs(input: BrowserAgentToolInput): LocalAgentBrowserTabInfo[] {
    const activeId = activeRecord(input)?.id ?? null
    return ownTabs(input).map((record) => ({
      id: record.id,
      owner: record.owner,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      ...(record.scopeId ? { scopeId: record.scopeId } : {}),
      ...(record.threadId ? { threadId: record.threadId } : {}),
      title: record.title,
      url: record.url,
      active: record.id === activeId,
      ...(record.viewport ? { viewport: { width: record.viewport.width, height: record.viewport.height, deviceScaleFactor: 1 } } : {}),
    }))
  }

  /**
   * 用户在该标签上留下的网页标注：Agent 按 tabId 就能知道「这里被标了什么、要求改什么」。
   * 标注存在主进程（渲染层 store 只是镜像），所以工具侧直接读。
   */
  function tabAnnotations(tabId: string): import('../../../shared/browserPanel/annotation').BrowserPanelAnnotation[] {
    try {
      return deps.panel.listAnnotations(tabId)
    } catch {
      return []
    }
  }

  /** 标注压成一段可读文字（接在标签/快照详情后面）；没有标注时返回空串。 */
  function annotationDetail(tabId: string, limit = 5): string {
    const list = tabAnnotations(tabId)
    if (list.length === 0) return ''
    const lines = list.slice(-limit).map((item, index) => {
      const quote = item.note || item.text || '(no comment)'
      return `${index + 1}. ${item.selector || item.tag || '(unknown element)'} — "${quote.slice(0, 160)}"`
    })
    return ['[User annotations on this tab]', `The user marked ${list.length} spot(s) on this page; treat them as explicit instructions for those elements.`, ...lines].join('\n')
  }

  /** 标注的结构化摘要（最多 10 条）：随 browser_tabs / browser_snapshot 返回给模型。 */
  function annotationPayload(tabId: string): { annotationCount: number; annotations: Array<{ id: string; note: string; selector: string; text: string; createdAt: number }> } | null {
    const list = tabAnnotations(tabId)
    if (list.length === 0) return null
    return {
      annotationCount: list.length,
      annotations: list.slice(-10).map((item) => ({ id: item.id, note: item.note, selector: item.selector, text: item.text, createdAt: item.createdAt })),
    }
  }

  async function listScopeTabsWithHealth(input: BrowserAgentToolInput): Promise<LocalAgentBrowserTabInfo[]> {
    const tabs = listScopeTabs(input)
    return await Promise.all(
      tabs.map(async (tab) => {
        if (tab.owner !== 'agent') return tab
        const health = await deps.runtimeHost.measure(tab.id).catch(() => undefined)
        return health ? { ...tab, health } : tab
      }),
    )
  }

  function stepsRisk(input: BrowserAgentToolInput, steps: readonly BrowserStep[]): { level: BrowserRiskLevel; reasons: string[] } {
    let level: BrowserRiskLevel = 0
    const reasons: string[] = []
    const record = activeRecord(input)
    const rec = record ? snapshots.latest(record.id) : null
    const visit = (list: readonly BrowserStep[]) => {
      for (const step of list) {
        const label = step.target?.name || step.target?.text || step.target?.label || (step.target?.ref && rec?.byRef.get(step.target.ref)?.name) || ''
        const assessment = assessBrowserRisk({ declared: step.sideEffects, action: step.action, label, hasNavigation: step.action === 'goto' })
        if (assessment.level > level) level = assessment.level
        if (assessment.level >= 2) reasons.push(`${step.action}: L${assessment.level}`)
        if (step.steps) visit(step.steps)
        if (step.then) visit(step.then)
        if (step.else) visit(step.else)
      }
    }
    visit(steps)
    return { level, reasons }
  }

  function panelNavigate(input: BrowserAgentToolInput, ctx: PageContext) {
    return async (url: string): Promise<void> => {
      const decision = evaluateBrowserNavigation(url, config())
      if (!decision.ok) throw new BrowserToolError(decision.code, decision.reason)
      await ctx.page.goto(decision.url.toString(), { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
      await guardPage(ctx.page, input.projectPath)
    }
  }

  function actionTarget(args: Record<string, unknown>): WaitTarget | undefined {
    const ref = readString(args, 'ref')
    if (ref) return { ref }
    const role = readString(args, 'role')
    const name = readString(args, 'name')
    if (role && name) return { role, name }
    return undefined
  }

  async function createMarker(ctx: PageContext, target: WaitTarget | undefined, targetText?: () => Promise<string>): Promise<BrowserActionMarker> {
    const tracker = await ensureTracker(ctx.record)
    const marker = await buildActionMarker({
      tabId: ctx.record.id,
      page: ctx.page,
      tracker,
      ...(target ? { target } : {}),
      ...(targetText ? { targetLocatorText: targetText } : {}),
    })
    markers.save(marker)
    return marker
  }

  function waitResolver(ctx: PageContext, snapshotId: string | undefined) {
    return createTargetResolver({
      page: ctx.page,
      ...(snapshotId ? { snapshotId } : {}),
      resolveRef: (sid, ref) => resolveSnapshotLocator(ctx.page, ctx.record.id, sid, ref),
    })
  }

  function firstLine(text: string): string {
    return (
      text
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.trim()
        .slice(0, 120) ?? ''
    )
  }

  async function handleSnapshot(ctx: PageContext, args: Record<string, unknown>): Promise<BrowserToolOutcome> {
    const mode = readString(args, 'mode') || 'overview'
    const tabId = ctx.record.id
    const currentEpoch = deps.panel.getRecord(tabId)?.documentEpoch ?? 0
    // 每个返回都带上跑的是哪一版（主进程构建时注入的 git short sha）：
    // 用户跑的是已安装包，光看版本号分不出新旧，以前只能靠错误文案猜。
    const build = appBuildLabel()

    const resolveRecord = (): SnapshotRecord => {
      const snapshotId = readString(args, 'snapshotId')
      const record = snapshotId ? snapshots.get(snapshotId) : snapshots.latest(tabId)
      if (!record) throw new BrowserToolError('SNAPSHOT_NOT_FOUND', 'Call browser_snapshot(mode="overview") first.')
      if (record.tabId !== tabId) throw new BrowserToolError('SNAPSHOT_NOT_FOUND', 'The snapshot belongs to another tab.')
      return record
    }

    const refresh = args.refresh === true
    const collect = async (): Promise<SnapshotRecord> => {
      const payload = await ctx.page.evaluate(collectBrowserSnapshotIndex, SNAPSHOT_MAX_NODES)
      return snapshots.create({ tabId, documentEpoch: currentEpoch, payload })
    }

    if (mode === 'overview') {
      const snapshotId = readString(args, 'snapshotId')
      let record: SnapshotRecord
      if (snapshotId && !refresh) {
        record = resolveRecord()
      } else {
        record = await collect()
      }
      const offset = Math.max(0, Math.trunc(Number(args.cursor) || 0))
      const limit = readNumber(args, 'limit', OVERVIEW_PAGE_SIZE, 1, 200)
      const maxChars = readNumber(args, 'maxChars', 12_000, 1_000, 40_000)
      const slice = record.nodes.slice(offset, offset + limit)
      const result = buildSnapshotResult(record, { nodes: slice, documentStale: record.documentEpoch !== currentEpoch, maxChars, build })
      const consumed = offset + result.nodes.length
      const nextCursor = consumed < record.nodes.length ? String(consumed) : undefined
      if (nextCursor) result.nextCursor = nextCursor
      const text = formatSnapshotText(result)
      // 用户标过的位置随快照一起给：否则模型只能看到 DOM，不知道用户已经指了哪儿。
      const markers = annotationDetail(tabId)
      return {
        ok: true,
        summary: `${result.nodes.length} nodes${nextCursor ? ' (more)' : ''} · ${shortUrl(record.pageUrl)}`,
        detail: markers ? `${text}\n\n${markers}` : text,
        data: {
          snapshotId: record.id,
          epoch: record.documentEpoch,
          totalNodes: record.totalNodes,
          scannedNodes: record.scannedNodes,
          indexedNodes: record.indexedNodes,
          captureTruncated: record.captureTruncated,
          nextCursor,
          documentStale: result.documentStale,
          build,
          text,
          ...(annotationPayload(tabId) ?? {}),
        },
      }
    }

    if (mode === 'search') {
      // 动态表单（点“添加”后长出新字段）靠缓存索引搜不到：refresh、无缓存或页面已导航时按活 DOM 重建。
      const cached = refresh ? null : snapshots.latest(tabId)
      const record = cached && cached.documentEpoch === currentEpoch ? cached : await collect()
      const query = readString(args, 'query').toLowerCase()
      const role = readString(args, 'role').toLowerCase()
      const matches = record.nodes.filter((node) => {
        if (role && node.role.toLowerCase() !== role) return false
        if (!query) return true
        return [node.name, node.text, node.placeholder, node.href, node.value, node.fieldId].some((field) => typeof field === 'string' && field.toLowerCase().includes(query))
      })
      const offset = Math.max(0, Math.trunc(Number(args.cursor) || 0))
      const limit = readNumber(args, 'limit', SEARCH_PAGE_SIZE, 1, 100)
      const slice = matches.slice(offset, offset + limit)
      // 索引完整 ≠ 页面上没有：还要确认「没有可见交互元素漏掉」，否则 0 命中是假阴性。
      const searchComplete = !record.captureTruncated && record.unindexedInteractive === 0
      const unindexedHint = record.unindexedInteractiveSamples.length > 0 ? `（如：${record.unindexedInteractiveSamples.join(' / ')}）` : ''
      const note =
        matches.length === 0
          ? record.captureTruncated
            ? '索引不完整（captureTruncated），无法确认页面没有该目标。'
            : record.unindexedInteractive > 0
              ? `索引内无命中，但页面上还有 ${record.unindexedInteractive} 个可见控件没被索引${unindexedHint}；试 refresh:true 或改 selector（该类控件通常在弹层里）。`
              : undefined
          : undefined
      const result = buildSnapshotResult(record, {
        nodes: slice,
        documentStale: record.documentEpoch !== currentEpoch,
        matches: matches.length,
        searchComplete,
        build,
        ...(note ? { note } : {}),
      })
      const consumed = offset + result.nodes.length
      const nextCursor = consumed < matches.length ? String(consumed) : undefined
      if (nextCursor) result.nextCursor = nextCursor
      const text = formatSnapshotText(result)
      return {
        ok: true,
        summary: `${matches.length} match(es)${searchComplete ? '' : ' (index incomplete)'}`,
        detail: text,
        data: {
          snapshotId: record.id,
          matches: matches.length,
          searchComplete,
          nextCursor,
          captureTruncated: record.captureTruncated,
          unindexedInteractive: record.unindexedInteractive,
          ...(record.unindexedInteractiveSamples.length > 0 ? { unindexedInteractiveSamples: record.unindexedInteractiveSamples } : {}),
          build,
          text,
        },
      }
    }

    if (mode === 'form') {
      // 控件级读模型：label / 必填 / 当前值 / 校验错误 / 是否为空，一次给全。
      const state: FormStatePayload = await ctx.page.evaluate(collectFormState, FORM_MAX_FIELDS)
      const lines = state.fields.map((field) => {
        const tags = [field.required ? 'required' : '', field.kind, field.fieldId ? `field=${field.fieldId}` : ''].filter(Boolean)
        const head = `- ${field.label || '(unlabeled)'} [${tags.join(' ')}]`
        const value = field.checked !== undefined ? (field.checked ? 'checked' : 'unchecked') : field.value ? field.value : '(empty)'
        // 自定义下拉的选中值只能从展示文本读：不标出来源的话，模型会以为 input.value 真有这个值。
        const source = field.valueFrom === 'display' ? ' (from display text)' : ''
        const error = field.error ? ` · error: ${field.error}` : ''
        return `${head} = ${value}${source}${error}`
      })
      const header = [`URL: ${ctx.page.url()}`, `form: ${state.fields.length} field(s) · ${state.emptyRequired} required empty · ${state.errorCount} error(s)${state.truncated ? ' (truncated)' : ''} · build ${build}`]
      const note = state.emptyRequired > 0 ? `Still missing ${state.emptyRequired} required value(s); submitting now would be rejected.` : state.fields.length === 0 ? 'No visible form control was found; take an overview snapshot instead.' : 'All required fields are filled.'
      const text = [...header, '', ...lines, '', note].join('\n')
      return {
        ok: true,
        summary: `${state.fields.length} field(s) · ${state.emptyRequired} required empty`,
        detail: text,
        data: { url: ctx.page.url(), emptyRequired: state.emptyRequired, errorCount: state.errorCount, truncated: state.truncated, build, fields: state.fields, text },
      }
    }

    if (mode === 'node') {
      const record = resolveRecord()
      const ref = readString(args, 'ref')
      if (!ref) throw new BrowserToolError('INVALID_ARGS', 'mode="node" requires ref.')
      const node = record.byRef.get(ref)
      if (!node) throw new BrowserToolError('REF_STALE', `Ref ${ref} is not in snapshot ${record.id}.`)
      const nodes = [node]
      let parentRef = node.parentRef
      while (parentRef && nodes.length < 8) {
        const parent = record.byRef.get(parentRef)
        if (!parent) break
        nodes.unshift(parent)
        parentRef = parent.parentRef
      }
      const children = record.nodes.filter((item) => item.parentRef === ref).slice(0, 20)
      const result = buildSnapshotResult(record, { nodes: [...nodes, ...children], documentStale: record.documentEpoch !== currentEpoch, build })
      const text = formatSnapshotText(result)
      return { ok: true, summary: `${node.role}${node.name ? ` "${node.name}"` : ''}`, detail: text, data: { snapshotId: record.id, ref, build, text } }
    }

    throw new BrowserToolError('INVALID_ARGS', 'mode must be overview, search, form or node.')
  }

  async function executeWait(input: BrowserAgentToolInput, ctx: PageContext, args: Record<string, unknown>): Promise<BrowserToolOutcome> {
    const normalized = normalizeWaitInput(args)
    if (!normalized.ok) throw new BrowserToolError('INVALID_ARGS', normalized.error)
    const request: BrowserWaitInput = normalized.input
    const tracker = await ensureTracker(ctx.record)
    const resolver = waitResolver(ctx, request.snapshotId)
    const waitPage = createWaitPage({ page: ctx.page, resolver })
    // ref 在等待开始前验证一次，之后按稳定定位每 tick 重新查。
    for (const condition of request.conditions) {
      const targets = 'target' in condition && condition.target ? [condition.target] : []
      for (const target of targets) {
        if (target.ref) await resolver.locateVerified(target)
      }
    }
    let marker: BrowserActionMarker | null = null
    if (request.actionId) {
      marker = markers.get(ctx.record.id, request.actionId)
      if (!marker) throw new BrowserToolError('INVALID_ARGS', `actionId ${request.actionId} is unknown or expired for this tab.`)
    }
    // 不传 actionId 时基线取等待开始（手册 P1-5/P1-6）；不要回退最近 marker，否则等待前已完成的下载/弹窗会被当成本次事件。
    const result = await runWait(request, {
      page: waitPage,
      activity: tracker,
      tabId: ctx.record.id,
      ...(marker ? { marker } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      onTick: () => tracker.refresh(),
      suspended: () => suspendedAt !== null,
    })
    console.debug('[browser-wait] settle', {
      tabId: ctx.record.id,
      status: result.status,
      elapsedMs: result.elapsedMs,
      matched: result.matched.length,
      unmatched: result.unmatched,
    })
    const health = await deps.runtimeHost.measure(ctx.record.id).catch(() => undefined)
    const data: Record<string, unknown> = {
      ...result,
      ...(health ? { health } : {}),
    }
    if (result.status === 'aborted') return { ok: false, code: 'CANCELLED', summary: waitStatusSummary(result, request.conditions.length), detail: waitStatusDetail(result), data, error: 'The wait was cancelled.' }
    if (result.status === 'page_closed') return { ok: false, code: 'PAGE_CLOSED', summary: waitStatusSummary(result, request.conditions.length), detail: waitStatusDetail(result), data, error: 'The page was closed.' }
    return {
      ok: true,
      summary: waitStatusSummary(result, request.conditions.length),
      detail: waitStatusDetail(result),
      data,
    }
  }

  async function executeEvaluate(input: BrowserAgentToolInput, ctx: PageContext, args: Record<string, unknown>): Promise<BrowserToolOutcome> {
    if (!config().pageScript) return { ok: false, code: 'EVAL_DISABLED', summary: 'Page scripts are disabled in settings.', error: 'Page scripts are disabled in settings.' }
    const script = typeof args.script === 'string' ? args.script : ''
    const description = typeof args.description === 'string' ? args.description.trim().slice(0, EVAL_DESCRIPTION_MAX_CHARS) : ''
    if (!script) throw new BrowserToolError('INVALID_ARGS', 'script is required.')
    if (script.length > EVAL_SCRIPT_MAX_CHARS) throw new BrowserToolError('INVALID_ARGS', `script is longer than ${EVAL_SCRIPT_MAX_CHARS} characters.`)
    if (!isFunctionExpression(script)) throw new BrowserToolError('INVALID_ARGS', 'script must be a function expression like () => { ... }.')
    const timeoutMs = readNumber(args, 'timeoutMs', EVAL_DEFAULT_TIMEOUT_MS, 1_000, EVAL_MAX_TIMEOUT_MS)
    const risk = assessEvaluateRisk(script)
    const origin = originOf(ctx.page.url())
    if (deps.getCommandPolicy() === 'ask') {
      const decision = await deps.approvals.request({
        source: 'app-tool',
        kind: 'command',
        command: `执行页面脚本（L${risk.level}）：${description || firstLine(script)}`,
        cwd: input.projectPath,
        timeoutSec: 0,
        context: {
          projectId: input.projectId,
          runId: input.runId,
          threadId: input.threadId,
          browserAction: {
            risk: risk.level,
            action: 'evaluate',
            script,
            scriptChars: script.length,
            ...(origin ? { origin } : {}),
            reasons: risk.reasons,
          },
        },
      })
      if (!decision.approved) return { ok: false, code: 'ACTION_FAILED', summary: 'The page script was rejected.', error: 'Rejected by the user.' }
    }
    const outcome = await evaluator.execute({ page: ctx.page, script, timeoutMs, ...(input.signal ? { signal: input.signal } : {}) })
    console.debug('[browser-eval] finish', {
      tabId: ctx.record.id,
      ok: outcome.ok,
      code: outcome.code,
      elapsedMs: outcome.elapsedMs,
      queueMs: outcome.queueMs,
      pageExecutionState: outcome.pageExecutionState,
      risk: risk.level,
      scriptChars: script.length,
    })
    const bytes = outcome.result === undefined ? 0 : Buffer.byteLength(JSON.stringify(outcome.result), 'utf8')
    const data: Record<string, unknown> = {
      url: ctx.page.url(),
      result: outcome.result ?? null,
      truncated: outcome.truncated === true,
      ...(outcome.truncated ? { originalBytes: outcome.originalBytes, preview: outcome.preview } : {}),
      elapsedMs: outcome.elapsedMs,
      queueMs: outcome.queueMs,
      pageExecutionState: outcome.pageExecutionState,
      risk: risk.level,
    }
    if (!outcome.ok) {
      return {
        ok: false,
        code: outcome.code ?? 'ACTION_FAILED',
        summary: outcome.code === 'EVAL_BUSY' ? 'Page busy' : outcome.code === 'PAGE_UNRESPONSIVE' ? 'Page unresponsive' : outcome.code === 'EVAL_TIMEOUT' ? `Script timed out · ${formatDuration(timeoutMs)}` : 'Script failed',
        detail: outcome.error,
        data,
        error: outcome.error ?? 'The script failed.',
      }
    }
    return {
      ok: true,
      summary: outcome.truncated ? `Evaluated · ${formatDuration(outcome.elapsedMs)} · truncated` : `Evaluated · ${formatDuration(outcome.elapsedMs)} · ${(bytes / 1024).toFixed(1)}KB`,
      detail: outcome.truncated ? `Result exceeded the budget; preview:\n${outcome.preview ?? ''}` : undefined,
      data,
    }
  }

  async function executeInjectCss(input: BrowserAgentToolInput, target: { record: BrowserPanelTabRecord; url: string }, args: Record<string, unknown>): Promise<BrowserToolOutcome> {
    const remove = args.remove === true
    const scope = readString(args, 'scope') === 'origin' ? 'origin' : 'tab'
    const styleId = readString(args, 'styleId')
    const description = typeof args.description === 'string' ? args.description.trim().slice(0, 200) : ''
    const css = typeof args.css === 'string' ? args.css : ''
    if (!remove) {
      if (!css) throw new BrowserToolError('INVALID_ARGS', 'css is required unless remove=true.')
      if (Buffer.byteLength(css, 'utf8') > MAX_CSS_BYTES) throw new BrowserToolError('STYLE_TOO_LARGE', 'A style is limited to 64KB.')
    }
    const origin = originOf(target.url)
    if (scope === 'origin' && deps.getCommandPolicy() === 'ask') {
      const decision = await deps.approvals.request({
        source: 'app-tool',
        kind: 'command',
        command: remove ? `移除 ${origin} 的持久站点样式` : `为 ${origin} 添加持久站点样式：${description || '自定义样式'}`,
        cwd: input.projectPath,
        timeoutSec: 0,
        context: {
          projectId: input.projectId,
          runId: input.runId,
          threadId: input.threadId,
          browserAction: { risk: 2, action: 'inject-css', ...(origin ? { origin } : {}), reasons: ['persistent styles'] },
        },
      })
      if (!decision.approved) return { ok: false, code: 'ACTION_FAILED', summary: 'The style change was rejected.', error: 'Rejected by the user.' }
    }
    if (remove) {
      const result = await injector.remove({ tabId: target.record.id, ...(styleId ? { styleId } : {}), scope })
      // 面板跟着 Agent 的行动走：注入/撤销都广播一次活动（用户标签需显式允许）。
      deps.panel.touch(target.record.id, target.record.owner === 'agent' ? { threadId: input.threadId } : { userTab: true, threadId: input.threadId })
      return {
        ok: true,
        summary: result.removed ? `Removed ${result.removed} style(s)` : 'No matching styles',
        data: { scope: result.scope, ...(result.origin ? { origin: result.origin } : {}), removed: result.removed ?? 0, owner: target.record.owner },
      }
    }
    // 目标可能是用户自己的标签（用户明确要求改样式）：所有权校验/审批由调用方（assertTabAccess）完成，
    // 这里把“已批准”转成注入器的显式许可位，避免绕过审批直接改用户页面。
    const owner = target.record.owner
    const result = await injector.apply({
      tabId: target.record.id,
      css,
      scope,
      ...(description ? { description } : {}),
      ...(owner === 'agent' ? {} : { allowUserTab: true }),
    })
    deps.panel.touch(target.record.id, owner === 'agent' ? { threadId: input.threadId } : { userTab: true, threadId: input.threadId })
    return {
      ok: true,
      summary: `${scope === 'origin' ? 'Injected 1 style (origin, persistent)' : 'Injected 1 style (tab)'}${owner === 'agent' ? '' : ' into the user tab'}`,
      data: { styleId: result.styleId, scope: result.scope, ...(result.origin ? { origin: result.origin } : {}), applied: result.applied, owner },
    }
  }

  async function executeToolInternal(input: BrowserAgentToolInput): Promise<BrowserToolOutcome> {
    ensurePowerListeners()
    const cfg = config()
    if (!cfg.enabled) return { ok: false, code: 'BROWSER_DISABLED', summary: 'The browser is disabled in settings.', error: 'The browser is disabled in settings.' }
    const args = input.args ?? {}
    touchScope(input)
    try {
      switch (input.name) {
        case 'browser_navigate': {
          const decision = evaluateBrowserNavigation(readString(args, 'url'), cfg)
          if (!decision.ok) return { ok: false, code: decision.code, summary: decision.reason, error: decision.reason }
          return await runAction(input, { createUrl: decision.url.toString() }, async ({ page }) => {
            const response = await page.goto(decision.url.toString(), { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
            await page.waitForTimeout(250)
            const title = (await page.title()).trim()
            return { ok: true, summary: `${title || '(untitled)'} · ${shortUrl(page.url())}`, data: { url: page.url(), title, status: response?.status() ?? null } }
          })
        }
        case 'browser_open_file': {
          const target = await resolveProjectHtmlTarget(input.projectPath, readString(args, 'path'), readString(args, 'hash') || undefined)
          return await runAction(input, { createUrl: target.fileUrl }, async ({ page }) => {
            await page.goto(target.fileUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS })
            await page.waitForTimeout(200)
            return { ok: true, summary: `Opened ${readString(args, 'path')}`, data: { url: page.url(), title: await page.title(), local: true } }
          })
        }
        case 'browser_snapshot': {
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, (ctx) => handleSnapshot(ctx, args))
        }
        case 'browser_click': {
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const locator = await locatorForAction(ctx.page, ctx.record.id, args, true)
            const label = (await locator.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 80)
            const marker = await createMarker(ctx, actionTarget(args), () => locator.innerText({ timeout: 1_000 }).catch(() => ''))
            // 点击前后各采一次交互签名：只回 clicked 的话，模型分不清“打开了下拉”和“什么也没发生”。
            const before = await ctx.page.evaluate(captureInteractionSignature).catch(() => null)
            // 无可见变化时自动「同目标重试 → 换祖先容器」：8–9s 的首点无效是实测过的真实形态。
            const clicked = await clickWithNoChangeFallback(before, locator, {
              timeoutMs: ACTION_TIMEOUT_MS,
              clickCount: args.doubleClick === true ? 2 : 1,
              settleMs: 150,
              remainingMs: 20_000,
              click: clickLocator,
              signature: () => ctx.page.evaluate(captureInteractionSignature).catch(() => null),
            })
            const effectNote = clicked.effect && clicked.effect !== 'no visible change' ? ` · ${clicked.effect}` : ''
            const retryNote = describeClickRetry(clicked)
            return {
              ok: true,
              summary: label ? `Clicked "${label}"${effectNote}${retryNote ? ` ${retryNote}` : ''}` : `Clicked element${effectNote}${retryNote ? ` ${retryNote}` : ''}`,
              data: {
                url: ctx.page.url(),
                ref: readString(args, 'ref') || null,
                actionId: marker.actionId,
                effect: clicked.effect,
                ...(clicked.retried ? { retried: clicked.rescuedBy || 'none' } : {}),
              },
            }
          })
        }
        case 'browser_type': {
          const text = typeof args.text === 'string' ? args.text : ''
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const locator = await locatorForAction(ctx.page, ctx.record.id, args, true)
            const marker = await createMarker(ctx, actionTarget(args), () => locator.innerText({ timeout: 1_000 }).catch(() => ''))
            await fillLocator(locator, text)
            const submit = readString(args, 'submit')
            if (submit === 'enter') await locator.press('Enter')
            else if (submit === 'click') {
              const submitButton = ctx.page.locator('form button[type="submit"], form input[type="submit"]').first()
              if ((await submitButton.count()) > 0) await clickLocator(submitButton, { timeout: ACTION_TIMEOUT_MS })
              else await locator.press('Enter')
            }
            return { ok: true, summary: `Typed ${text.length} chars`, data: { url: ctx.page.url(), submitted: Boolean(submit), actionId: marker.actionId } }
          })
        }
        case 'browser_press_key': {
          const key = readString(args, 'key')
          if (!key) throw new BrowserToolError('INVALID_ARGS', 'key is required')
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const marker = await createMarker(ctx, undefined)
            await ctx.page.keyboard.press(key)
            await ctx.page.waitForTimeout(100)
            return { ok: true, summary: `Pressed ${key}`, data: { url: ctx.page.url(), actionId: marker.actionId } }
          })
        }
        case 'browser_select_option': {
          const values = Array.isArray(args.values) ? args.values.filter((value): value is string => typeof value === 'string') : []
          if (values.length === 0) throw new BrowserToolError('INVALID_ARGS', 'values is required')
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const locator = await locatorForAction(ctx.page, ctx.record.id, args, true)
            const selected = await locator.selectOption(values, { timeout: ACTION_TIMEOUT_MS })
            return { ok: true, summary: `Selected ${selected.join(', ') || values.join(', ')}`, data: { url: ctx.page.url(), values } }
          })
        }
        case 'browser_hover': {
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const locator = await locatorForAction(ctx.page, ctx.record.id, args, false)
            await locator.hover({ timeout: ACTION_TIMEOUT_MS })
            await ctx.page.waitForTimeout(150)
            return { ok: true, summary: 'Hovered element', data: { url: ctx.page.url() } }
          })
        }
        case 'browser_scroll': {
          const direction = readString(args, 'direction') || 'down'
          const amount = readNumber(args, 'amount', DEFAULT_SCROLL_AMOUNT, 50, 10_000)
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const alignArg = readString(args, 'align')
            const align: ScrollLogicalPosition = alignArg === 'start' ? 'start' : alignArg === 'end' ? 'end' : 'center'
            // 给了目标就滚到元素，否则滚整个页面（自动识别真正的滚动容器）。
            const selector = readString(args, 'selector')
            if (readString(args, 'ref') || selector) {
              const locator = readString(args, 'ref') ? await locatorForAction(ctx.page, ctx.record.id, args, false) : ctx.page.locator(selector).filter({ visible: true }).first()
              await locator.evaluate((element, block) => (element as HTMLElement).scrollIntoView({ block, inline: 'nearest' }), align)
              return { ok: true, summary: `Scrolled to element (align ${align})`, data: { url: ctx.page.url() } }
            }
            const mode: 'up' | 'down' | 'top' | 'bottom' = direction === 'top' || direction === 'bottom' || direction === 'up' ? direction : 'down'
            const result = await ctx.page.evaluate(scrollDocumentInPage, { mode, amount })
            const max = Math.max(0, result.scrollHeight - result.clientHeight)
            const percent = max > 0 ? Math.round((result.scrollTop / max) * 100) : 100
            return {
              ok: true,
              summary: `Scrolled ${direction} · ${result.container} ${result.scrollTop}/${max}px (${percent}%)`,
              data: { url: ctx.page.url(), container: result.container, scrollTop: result.scrollTop, max },
            }
          })
        }
        case 'browser_wait_for': {
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, (ctx) => executeWait(input, ctx, args))
        }
        case 'browser_screenshot': {
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            try {
              const ref = readString(args, 'ref')
              const buffer = ref ? await (await locatorForAction(ctx.page, ctx.record.id, args, false)).screenshot({ timeout: 10_000 }) : await ctx.page.screenshot({ fullPage: args.fullPage === true, timeout: 20_000, animations: 'disabled' })
              const image = encodeScreenshot(buffer, cfg)
              const title = ctx.record.title || shortUrl(ctx.page.url())
              return { ok: true, summary: `Screenshot ${image.width}×${image.height}`, data: { url: ctx.page.url(), title, fullPage: args.fullPage === true }, image: { ...image, label: title || 'page screenshot' } }
            } catch (error) {
              if (error instanceof Error && /0 width|0 height/i.test(error.message)) {
                throw new BrowserToolError('PAGE_VIEWPORT_UNAVAILABLE', 'The page viewport is zero; the tab could not be recovered for capture.')
              }
              throw error
            }
          })
        }
        case 'browser_tabs': {
          const action = readString(args, 'action') || 'list'
          if (action === 'new') {
            const url = readString(args, 'url')
            const decision = url ? evaluateBrowserNavigation(url, cfg) : null
            if (decision && !decision.ok) return { ok: false, code: decision.code, summary: decision.reason, error: decision.reason }
            if (ownTabs(input).length >= cfg.maxTabsPerThread) {
              const oldest = ownTabs(input)[0]
              if (oldest) {
                deps.panel.closeTab(oldest.id)
                snapshots.dropTab(oldest.id)
                disposeTabRuntime(oldest.id)
              }
            }
            const record = deps.panel.createAgentTab({ projectId: input.projectId, scopeId: scopeIdOf(input), threadId: input.threadId, url: decision?.ok ? decision.url.toString() : undefined })
            activeByScope.set(scopeKeyOf(input), record.id)
            deps.panel.setActive(record.id)
            deps.panel.touch(record.id)
            await bridge.waitForPage(record.id).catch(() => null)
            requestStatus()
            return { ok: true, summary: decision?.ok ? `Opened tab ${shortUrl(record.url)}` : 'Opened a new tab', data: { url: record.url, tabs: listScopeTabs(input) } }
          }
          if (action === 'select' || action === 'close') {
            const tabId = readString(args, 'tabId')
            const record = tabId ? deps.panel.getRecord(tabId) : null
            if (!record) return { ok: false, code: 'TAB_NOT_FOUND', summary: `Tab ${tabId || '(missing tabId)'} was not found.`, error: 'Tab not found.' }
            await assertTabAccess(record, input)
            if (action === 'select') {
              if (isOwned(record, input)) {
                activeByScope.set(scopeKeyOf(input), record.id)
                deps.panel.setActive(record.id)
                deps.panel.touch(record.id)
                touchScope(input)
              }
              const page = await bridge.resolvePage(record.id).catch(() => null)
              const title = page ? (await page.title().catch(() => '')).trim() : record.title
              return { ok: true, summary: `Switched to ${title || shortUrl(record.url)}`, data: { url: record.url, tabs: listScopeTabs(input) } }
            }
            deps.panel.closeTab(record.id)
            snapshots.dropTab(record.id)
            disposeTabRuntime(record.id)
            if (activeByScope.get(scopeKeyOf(input)) === record.id) activeByScope.delete(scopeKeyOf(input))
            requestStatus()
            return { ok: true, summary: 'Tab closed', data: { tabs: listScopeTabs(input) } }
          }
          if (args.all === true) {
            const all = deps.panel.listTabs().map((record) => ({
              id: record.id,
              owner: record.owner,
              ...(record.projectId ? { projectId: record.projectId } : {}),
              title: record.title,
              url: record.url,
              active: [...activeByScope.values()].includes(record.id),
              ...(annotationPayload(record.id) ?? {}),
            }))
            return {
              ok: true,
              summary: `${all.length} tab(s) across owners${recentlyClosed.length > 0 ? ` · ${recentlyClosed.length} recently closed` : ''}`,
              detail: [
                all
                  .map((tab) => {
                    const head = `${tab.owner === 'agent' ? '[agent]' : '[user] '} ${tab.id} · ${tab.title || '(untitled)'} · ${shortUrl(tab.url)}`
                    const markers = annotationDetail(tab.id)
                    return markers
                      ? `${head}\n${markers
                          .split('\n')
                          .map((line) => `  ${line}`)
                          .join('\n')}`
                      : head
                  })
                  .join('\n'),
                recentlyClosedDetail(),
              ]
                .filter(Boolean)
                .join('\n'),
              data: { tabs: all, recentlyClosed: recentlyClosed.slice(0, 10) },
            }
          }
          const tabs = await listScopeTabsWithHealth(input)
          const enriched = tabs.map((tab) => {
            const payload = annotationPayload(tab.id)
            return payload ? { ...tab, ...payload } : tab
          })
          return {
            ok: true,
            summary: `${tabs.length} tab(s)${recentlyClosed.length > 0 ? ` · ${recentlyClosed.length} recently closed` : ''}`,
            detail: [
              enriched
                .map((tab) => {
                  const head = `${tab.active ? '*' : ' '} ${tab.id} · ${tab.title || '(untitled)'} · ${shortUrl(tab.url)}${tab.viewport ? ` · ${tab.viewport.width}×${tab.viewport.height}` : ''}`
                  const markers = annotationDetail(tab.id)
                  return markers
                    ? `${head}\n${markers
                        .split('\n')
                        .map((line) => `  ${line}`)
                        .join('\n')}`
                    : head
                })
                .join('\n'),
              recentlyClosedDetail(),
            ]
              .filter(Boolean)
              .join('\n'),
            data: { tabs: enriched, recentlyClosed: recentlyClosed.slice(0, 10) },
          }
        }
        case 'browser_set_viewport': {
          const tabId = readString(args, 'tabId')
          const target = tabId ? deps.panel.getRecord(tabId) : activeRecord(input)
          if (!target) return { ok: false, code: 'NO_ACTIVE_TAB', summary: 'No Agent tab is open in this conversation.', error: 'No active tab.' }
          if (!isOwned(target, input)) return { ok: false, code: 'TAB_ACCESS_DENIED', summary: 'Only Agent tabs owned by this conversation can change their viewport.', error: 'Tab access denied.' }
          let viewport: BrowserRuntimeViewport
          if (args.reset === true) {
            viewport = normalizeBrowserRuntimeViewport(cfg.runtimeViewport)
          } else {
            const width = Number(args.width)
            const height = Number(args.height)
            if (!Number.isFinite(width) || !Number.isFinite(height)) throw new BrowserToolError('INVALID_ARGS', 'width and height are required unless reset=true.')
            viewport = normalizeBrowserRuntimeViewport({ width, height, deviceScaleFactor: 1 })
          }
          const record = deps.panel.setViewport(target.id, { width: viewport.width, height: viewport.height })
          if (!record) return { ok: false, code: 'TAB_NOT_FOUND', summary: 'Tab not found.', error: 'Tab not found.' }
          return {
            ok: true,
            summary: `Viewport ${viewport.width}×${viewport.height}`,
            data: { tabId: record.id, viewport: { width: viewport.width, height: viewport.height } },
          }
        }
        case 'browser_close': {
          const closed = closeScopeTabs(input)
          return { ok: true, summary: closed > 0 ? `Closed ${closed} tab(s)` : 'No tabs to close', data: { closed } }
        }
        case 'browser_steps': {
          const normalized = normalizeBrowserStepsInput(args)
          if (!normalized) throw new BrowserToolError('INVALID_ARGS', 'steps must be a non-empty array of supported actions.')
          const total = countStepNodes(normalized.steps)
          if (total > normalized.limits.maxSteps) throw new BrowserToolError('INVALID_ARGS', `steps expand to ${total} actions; raise limits.maxSteps or split the call.`)
          const risk = stepsRisk(input, normalized.steps)
          if (risk.level >= 2 && deps.getCommandPolicy() === 'ask') {
            const decision = await deps.approvals.request({
              source: 'app-tool',
              kind: 'command',
              command: `浏览器多步操作（L${risk.level}）：${risk.reasons.slice(0, 4).join('；') || '声明了外部副作用'}`,
              cwd: input.projectPath,
              timeoutSec: 0,
              context: { projectId: input.projectId, threadId: input.threadId, browserAction: { risk: risk.level, action: 'steps', steps: total } },
            })
            if (!decision.approved) return { ok: false, code: 'ACTION_FAILED', summary: 'The browser action was rejected.', error: 'Rejected by the user.' }
          }
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const startedAt = Date.now()
            const resolver = waitResolver(ctx, normalized.snapshotId)
            const waitPage = createWaitPage({ page: ctx.page, resolver })
            const tracker = await ensureTracker(ctx.record)
            let internalMarker: BrowserActionMarker | undefined
            const outcome = await executeBrowserSteps(
              {
                page: ctx.page,
                snapshotId: normalized.snapshotId,
                timeoutMs: normalized.limits.timeoutMs,
                maxSteps: normalized.limits.maxSteps,
                startedAt,
                signal: input.signal,
                resolveRef: async (snapshotId, ref) => {
                  try {
                    return await resolveSnapshotLocator(ctx.page, ctx.record.id, snapshotId, ref)
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                resolveTarget: (target, options) => {
                  try {
                    // 动作路径用可见优先：页面常同时有「弹层里的可见副本」和「模板里的隐藏副本」。
                    // upload 例外：隐藏的 input[type=file] 才是真目标。
                    return options?.allowHidden ? resolver.locate(target) : resolver.locateVisible(target)
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                describeTarget: async (locator) => {
                  // 只为了摘要里的一句名字：不拿超时去卡步骤，拿不到就算了。
                  try {
                    const name = await locator.evaluate(describeActionTarget, undefined, { timeout: 1_000 })
                    return typeof name === 'string' ? name : ''
                  } catch {
                    return ''
                  }
                },
                click: async (locator, options) => {
                  try {
                    await clickLocator(locator, options)
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                fill: async (locator, text, options) => {
                  try {
                    await fillLocator(locator, text, options)
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                resolveUploadFiles: async (files) => {
                  try {
                    return await resolveUploadTargets(input.projectPath, files)
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                navigate: async (url) => {
                  try {
                    await panelNavigate(input, ctx)(url)
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                createMarker: async (target) => {
                  try {
                    const marker = await createMarker(ctx, target)
                    internalMarker = marker
                    return marker
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                interactionSignature: () => ctx.page.evaluate(captureInteractionSignature).catch(() => null),
                scrollDocument: async ({ direction, amount }) => {
                  try {
                    const result = await ctx.page.evaluate(scrollDocumentInPage, { mode: direction, amount })
                    const percent = result.scrollHeight > result.clientHeight ? Math.round((result.scrollTop / (result.scrollHeight - result.clientHeight)) * 100) : 100
                    return `${result.container} ${result.scrollTop}/${Math.max(0, result.scrollHeight - result.clientHeight)}px (${percent}%)`
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                scrollToElement: async (locator, align, timeoutMs) => {
                  try {
                    await locator.evaluate((element, block) => (element as HTMLElement).scrollIntoView({ block, inline: 'nearest' }), align, { timeout: timeoutMs })
                  } catch (error) {
                    throw stepErrorFrom(error)
                  }
                },
                runWait: (waitInput) =>
                  runWait(waitInput, {
                    page: waitPage,
                    activity: tracker,
                    tabId: ctx.record.id,
                    ...(internalMarker ? { marker: internalMarker } : {}),
                    ...(input.signal ? { signal: input.signal } : {}),
                    onTick: () => tracker.refresh(),
                    suspended: () => suspendedAt !== null,
                  }),
              },
              normalized.steps,
            )
            await guardPage(ctx.page, input.projectPath)
            const lines = outcome.steps.map((step, index) => `${index + 1}. ${step.action} · ${step.summary} · ${formatDuration(step.durationMs)}`)
            // 批量步骤中途失败时，已完成的步骤同样要回带：否则模型只知道第 2 步失败，
            // 不知道第 1 步已经把页面改成什么了（只能再拍一次快照去猜）。
            const doneNote = !outcome.ok && outcome.steps.length > 0 ? `\nAlready ran: ${outcome.steps.map((step, index) => `${index + 1}. ${step.action} · ${step.summary}`).join(' | ')}` : ''
            // 前缀同时进 error：模型看到的是 error 字段，只看 summary 的话「第几步失败 / 前面跑了几步」会丢。
            const failedNote = !outcome.ok && outcome.failedStep ? `Failed at step ${outcome.failedStep}${outcome.steps.length > 0 ? ` (${outcome.steps.length} step(s) ran before)` : ''}: ` : ''
            const failureText = outcome.error ? `${failedNote}${outcome.error}${doneNote}` : undefined
            const detail = [`URL: ${outcome.finalUrl}`, `Title: ${outcome.title || '(untitled)'}`, `risk: L${risk.level}`, '', ...lines, ...(failureText ? ['', `FAILED at step ${outcome.failedStep}: ${failureText}`] : [])].join('\n')
            const image = outcome.screenshots.length > 0 ? encodeScreenshot(outcome.screenshots[outcome.screenshots.length - 1], cfg) : undefined
            const lastActionId = [...outcome.steps].reverse().find((step) => step.actionId)?.actionId
            return {
              ok: outcome.ok,
              summary: outcome.ok ? `${outcome.steps.length} step(s) · ${shortUrl(outcome.finalUrl)}` : `Failed at step ${outcome.failedStep}${outcome.steps.length > 0 ? ` (${outcome.steps.length} step(s) ran before)` : ''}: ${outcome.error}`,
              detail,
              data: {
                url: outcome.finalUrl,
                title: outcome.title,
                steps: outcome.steps,
                failedStep: outcome.failedStep,
                risk: risk.level,
                ...(lastActionId ? { actionId: lastActionId } : {}),
                ...(failureText ? { error: failureText } : {}),
              },
              ...(failureText ? { error: failureText, code: outcome.code ?? 'ACTION_FAILED' } : {}),
              ...(image ? { image: { ...image, label: outcome.title || 'steps screenshot' } } : {}),
            }
          })
        }
        case 'browser_evaluate': {
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, (ctx) => executeEvaluate(input, ctx, args))
        }
        case 'browser_inject_css': {
          const injectTabId = readString(args, 'tabId') || undefined
          if (injectTabId) {
            const record = deps.panel.getRecord(injectTabId)
            if (!record) throw new BrowserToolError('TAB_NOT_FOUND', `Tab ${injectTabId} was not found.`)
            if (record.owner !== 'agent') {
              // 用户自己开的标签不由浏览器运行时宿主托管（ensureRunnable 会报 “tab view is not attached”），
              // 而样式注入只需要 WebContents：先过所有权/审批闸，再直接注入。
              await assertTabAccess(record, input)
              if (!deps.panel.getWebContents(injectTabId)) throw new BrowserToolError('PAGE_CLOSED', 'The tab is not available.')
              return await executeInjectCss(input, { record, url: record.url }, args)
            }
          }
          return await runAction(input, { tabId: injectTabId }, (ctx) => executeInjectCss(input, { record: ctx.record, url: ctx.page.url() }, args))
        }
        case 'browser_run': {
          if (!cfg.trustedMode) return { ok: false, code: 'EVAL_DISABLED', summary: 'browser_run requires trusted mode in settings.', error: 'Trusted mode is disabled.' }
          const code = typeof args.code === 'string' ? args.code : ''
          const timeoutMs = readNumber(args, 'timeoutMs', 30_000, 1_000, 120_000)
          if (deps.getCommandPolicy() === 'ask') {
            const decision = await deps.approvals.request({
              source: 'app-tool',
              kind: 'command',
              command: '执行受信模式浏览器脚本（脚本内点击/提交可能产生外部副作用）',
              cwd: input.projectPath,
              timeoutSec: 0,
              context: { projectId: input.projectId, threadId: input.threadId, browserAction: { risk: 2, action: 'evaluate' } },
            })
            if (!decision.approved) return { ok: false, code: 'ACTION_FAILED', summary: 'The browser script was rejected.', error: 'Rejected by the user.' }
          }
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const startedAt = Date.now()
            const outcome = await executeBrowserRun({ code, page: ctx.page, navigate: panelNavigate(input, ctx), timeoutMs })
            await guardPage(ctx.page, input.projectPath)
            const result = outcome.result as { base64?: string; mimeType?: string } | undefined
            const image = result?.base64 ? encodeScreenshot(Buffer.from(result.base64, 'base64'), cfg) : undefined
            const safeResult = result?.base64 ? { mimeType: result.mimeType ?? 'image/png', screenshot: true } : (outcome.result ?? null)
            return {
              ok: outcome.ok,
              summary: outcome.ok ? `Ran script · ${formatDuration(outcome.durationMs)}` : `Script failed · ${outcome.error ?? 'unknown error'}`,
              detail: outcome.ok ? `URL: ${ctx.page.url()}\nResult: ${JSON.stringify(safeResult).slice(0, 4_000)}` : `URL: ${ctx.page.url()}\nError: ${outcome.error}`,
              data: { url: ctx.page.url(), result: safeResult, durationMs: outcome.durationMs ?? Date.now() - startedAt, ...(outcome.error ? { error: outcome.error } : {}) },
              ...(outcome.error ? { error: outcome.error, code: 'ACTION_FAILED' as const } : {}),
              ...(image ? { image: { ...image, label: 'browser_run screenshot' } } : {}),
            }
          })
        }
        case 'browser_download':
          return { ok: false, code: 'DOWNLOAD_BLOCKED', summary: 'browser_download is reserved; downloads are handled by page actions.', error: 'Downloads are handled by page actions.' }
        default:
          return { ok: false, code: 'ACTION_FAILED', summary: `Unknown browser tool: ${input.name}`, error: `Unknown browser tool: ${input.name}` }
      }
    } catch (error) {
      if (input.signal?.aborted) return { ok: false, code: 'CANCELLED', summary: 'The browser action was cancelled.', error: 'cancelled' }
      return mapError(error)
    } finally {
      requestStatus()
    }
  }

  function executeTool(input: BrowserAgentToolInput): Promise<BrowserToolOutcome> {
    // 等待可并行（共享 Tracker）、evaluate 由执行器按 Page 串行、不同 Page 互不阻塞；
    // 不再用全局串行队列，否则并行子 Agent 会互相卡住。
    return executeToolInternal(input)
  }

  async function focusAgentWindow(): Promise<boolean> {
    for (const [key, tabId] of [...activeByScope.entries()].reverse()) {
      void key
      const record = deps.panel.getRecord(tabId)
      if (record) {
        deps.panel.setActive(tabId)
        return true
      }
      activeByScope.delete(key)
    }
    return false
  }

  async function cleanupOnQuit(): Promise<void> {
    if (powerListening) {
      powerMonitor.removeListener('suspend', onSuspend)
      powerMonitor.removeListener('resume', onResume)
      powerListening = false
    }
    for (const timer of idleTimers.values()) clearTimeout(timer)
    idleTimers.clear()
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = null
    for (const tracker of trackers.values()) tracker.dispose()
    trackers.clear()
    injector.disposeAll()
    markers.clear()
    snapshots.clear()
    await bridge.disconnect()
  }

  return {
    executeTool,
    getStatus,
    focusAgentWindow,
    cleanupOnQuit,
    handlePanelEvent,
    getPageExecutionState(tabId: string): BrowserPageExecutionState {
      const page = pageByTabId.get(tabId)
      return page ? evaluator.getPageExecutionState(page) : 'idle'
    },
  }
}

export type BrowserAgentService = ReturnType<typeof createBrowserAgentService>
