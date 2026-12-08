import { nativeImage } from 'electron'
import type { Locator, Page } from 'playwright-core'
import type { LocalAgentBrowserConfig, LocalAgentBrowserErrorCode, LocalAgentBrowserStatus, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'
import { evaluateBrowserNavigation, originMatchesRule, parseHttpUrl } from '../../../shared/browserAgent/urlPolicy'
import type { BrowserPanelTabRecord } from '../../../shared/browserPanel/types'
import type { ApprovalService } from '../approval/approval-service'
import type { BrowserPanelService } from '../browser-panel/browser-panel-service'
import { MAX_OUTPUT_IMAGE_BYTES, MAX_OUTPUT_IMAGE_DIMENSION } from '../local-agent/image-format'
import { resizeToFit } from '../local-agent/image-normalize'
import { createAgentBrowserBridge } from './agent-bridge'
import { executeBrowserRun } from './browser-run/executor'
import { BrowserStepError, executeBrowserSteps } from './browser-steps/executor'
import { type BrowserStep, countStepNodes, normalizeBrowserStepsInput } from './browser-steps/schema'
import { BrowserPathError, isFilePageInsideProject, resolveProjectHtmlTarget } from './file-path'
import { assessBrowserRisk, type BrowserRiskLevel } from './risk'
import { collectBrowserSnapshotIndex, describeBrowserRef } from './snapshot-script'
import { buildSnapshotResult, formatSnapshotText } from './snapshot-serialize'
import { createSnapshotStore } from './snapshot-store'
import type { SnapshotRecord } from './snapshot-types'

const NAVIGATION_TIMEOUT_MS = 30_000
const ACTION_TIMEOUT_MS = 8_000
const WAIT_TIMEOUT_MS = 10_000
const MAX_WAIT_TIMEOUT_MS = 30_000
const DEFAULT_SCROLL_AMOUNT = 600
const SNAPSHOT_MAX_NODES = 4_000
const OVERVIEW_PAGE_SIZE = 60
const SEARCH_PAGE_SIZE = 40

export interface BrowserAgentToolInput {
  name: string
  args: Record<string, unknown>
  projectId: string
  projectPath: string
  threadId?: string
  runId?: string
  /** 标签归属 scope：主 Agent 缺省用会话 id，子 Agent 用独立 scope。 */
  scopeId?: string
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
}

class BrowserToolError extends Error {
  constructor(
    public readonly code: LocalAgentBrowserErrorCode | 'INVALID_ARGS',
    message: string,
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

type PageContext = { record: BrowserPanelTabRecord; page: Page }

export function createBrowserAgentService(deps: BrowserAgentServiceDeps) {
  const bridge = createAgentBrowserBridge({ getPort: deps.getRemoteDebuggingPort, onDisconnected: () => requestStatus() })
  const snapshots = createSnapshotStore()
  const activeByScope = new Map<string, string>()
  const lastUsedByScope = new Map<string, number>()
  const idleTimers = new Map<string, NodeJS.Timeout>()
  let statusTimer: NodeJS.Timeout | null = null
  let queueTail: Promise<unknown> = Promise.resolve()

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
    }))
    const cfg = config()
    return { enabled: cfg.enabled, connected: bridge.isConnected(), trustedMode: cfg.trustedMode, tabs }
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
    return { record, page }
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

  async function runAction(input: BrowserAgentToolInput, options: { tabId?: string; createUrl?: string }, action: (ctx: PageContext) => Promise<BrowserToolOutcome>): Promise<BrowserToolOutcome> {
    const startedAt = Date.now()
    const ctx = await getPageForTool(input, options.tabId, { createUrl: options.createUrl })
    try {
      const outcome = await action(ctx)
      await guardPage(ctx.page, input.projectPath)
      if (outcome.detail === undefined) outcome.detail = `${shortUrl(ctx.page.url())} · ${formatDuration(Date.now() - startedAt)}`
      return outcome
    } finally {
      requestStatus()
    }
  }

  function isActionabilityTimeout(error: unknown): boolean {
    if (!(error instanceof Error)) return false
    if (error.name === 'TimeoutError') return true
    return /waiting for element to be visible|element is not stable|outside of the viewport|element is not enabled|element is not visible/i.test(error.message)
  }

  async function clickLocator(locator: Locator, options: { timeout: number; clickCount?: number }): Promise<void> {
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

  async function fillLocator(locator: Locator, text: string): Promise<void> {
    try {
      await locator.fill(text, { timeout: ACTION_TIMEOUT_MS })
      return
    } catch (error) {
      if (!isActionabilityTimeout(error)) throw error
      const usable = (await locator.isVisible().catch(() => false)) && (await locator.isEnabled().catch(() => false))
      if (!usable) throw error
      try {
        await locator.fill(text, { force: true, timeout: Math.min(ACTION_TIMEOUT_MS, 3_000) })
        return
      } catch {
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
    }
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

  function mapError(error: unknown): BrowserToolOutcome {
    if (error instanceof BrowserToolError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    if (error instanceof BrowserPathError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    if (error instanceof BrowserStepError) return { ok: false, code: error.code, summary: error.message, error: error.message }
    const message = error instanceof Error ? error.message : String(error)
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
    }))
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

  async function handleSnapshot(ctx: PageContext, args: Record<string, unknown>): Promise<BrowserToolOutcome> {
    const mode = readString(args, 'mode') || 'overview'
    const tabId = ctx.record.id
    const currentEpoch = deps.panel.getRecord(tabId)?.documentEpoch ?? 0

    const resolveRecord = (): SnapshotRecord => {
      const snapshotId = readString(args, 'snapshotId')
      const record = snapshotId ? snapshots.get(snapshotId) : snapshots.latest(tabId)
      if (!record) throw new BrowserToolError('SNAPSHOT_NOT_FOUND', 'Call browser_snapshot(mode="overview") first.')
      if (record.tabId !== tabId) throw new BrowserToolError('SNAPSHOT_NOT_FOUND', 'The snapshot belongs to another tab.')
      return record
    }

    if (mode === 'overview') {
      const snapshotId = readString(args, 'snapshotId')
      let record: SnapshotRecord
      if (snapshotId) {
        record = resolveRecord()
      } else {
        const payload = await ctx.page.evaluate(collectBrowserSnapshotIndex, SNAPSHOT_MAX_NODES)
        record = snapshots.create({ tabId, documentEpoch: currentEpoch, payload })
      }
      const offset = Math.max(0, Math.trunc(Number(args.cursor) || 0))
      const limit = readNumber(args, 'limit', OVERVIEW_PAGE_SIZE, 1, 200)
      const maxChars = readNumber(args, 'maxChars', 12_000, 1_000, 40_000)
      const slice = record.nodes.slice(offset, offset + limit)
      const result = buildSnapshotResult(record, { nodes: slice, documentStale: record.documentEpoch !== currentEpoch, maxChars })
      // 预算可能让部分节点这一页放不下：游标按真正返回的数量走，避免跳页丢节点。
      const consumed = offset + result.nodes.length
      const nextCursor = consumed < record.nodes.length ? String(consumed) : undefined
      if (nextCursor) result.nextCursor = nextCursor
      const text = formatSnapshotText(result)
      return {
        ok: true,
        summary: `${result.nodes.length} nodes${nextCursor ? ' (more)' : ''} · ${shortUrl(record.pageUrl)}`,
        detail: text,
        data: {
          snapshotId: record.id,
          epoch: record.documentEpoch,
          totalNodes: record.totalNodes,
          scannedNodes: record.scannedNodes,
          indexedNodes: record.indexedNodes,
          captureTruncated: record.captureTruncated,
          nextCursor,
          documentStale: result.documentStale,
          text,
        },
      }
    }

    if (mode === 'search') {
      const record = resolveRecord()
      const query = readString(args, 'query').toLowerCase()
      const role = readString(args, 'role').toLowerCase()
      const matches = record.nodes.filter((node) => {
        if (role && node.role.toLowerCase() !== role) return false
        if (!query) return true
        return [node.name, node.text, node.placeholder, node.href, node.value].some((field) => typeof field === 'string' && field.toLowerCase().includes(query))
      })
      const offset = Math.max(0, Math.trunc(Number(args.cursor) || 0))
      const limit = readNumber(args, 'limit', SEARCH_PAGE_SIZE, 1, 100)
      const slice = matches.slice(offset, offset + limit)
      const result = buildSnapshotResult(record, {
        nodes: slice,
        documentStale: record.documentEpoch !== currentEpoch,
        matches: matches.length,
        searchComplete: !record.captureTruncated,
        note: matches.length === 0 && record.captureTruncated ? '索引不完整（captureTruncated），无法确认页面没有该目标。' : undefined,
      })
      const consumed = offset + result.nodes.length
      const nextCursor = consumed < matches.length ? String(consumed) : undefined
      if (nextCursor) result.nextCursor = nextCursor
      const text = formatSnapshotText(result)
      return {
        ok: true,
        summary: `${matches.length} match(es)${record.captureTruncated ? ' (index incomplete)' : ''}`,
        detail: text,
        data: { snapshotId: record.id, matches: matches.length, searchComplete: !record.captureTruncated, nextCursor, captureTruncated: record.captureTruncated, text },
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
      const result = buildSnapshotResult(record, { nodes: [...nodes, ...children], documentStale: record.documentEpoch !== currentEpoch })
      const text = formatSnapshotText(result)
      return { ok: true, summary: `${node.role}${node.name ? ` "${node.name}"` : ''}`, detail: text, data: { snapshotId: record.id, ref, text } }
    }

    throw new BrowserToolError('INVALID_ARGS', 'mode must be overview, search or node.')
  }

  async function executeToolInternal(input: BrowserAgentToolInput): Promise<BrowserToolOutcome> {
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
            await clickLocator(locator, { timeout: ACTION_TIMEOUT_MS, clickCount: args.doubleClick === true ? 2 : 1 })
            await ctx.page.waitForTimeout(150)
            return { ok: true, summary: label ? `Clicked "${label}"` : 'Clicked element', data: { url: ctx.page.url(), ref: readString(args, 'ref') || null } }
          })
        }
        case 'browser_type': {
          const text = typeof args.text === 'string' ? args.text : ''
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const locator = await locatorForAction(ctx.page, ctx.record.id, args, true)
            await fillLocator(locator, text)
            const submit = readString(args, 'submit')
            if (submit === 'enter') await locator.press('Enter')
            else if (submit === 'click') {
              const submitButton = ctx.page.locator('form button[type="submit"], form input[type="submit"]').first()
              if ((await submitButton.count()) > 0) await clickLocator(submitButton, { timeout: ACTION_TIMEOUT_MS })
              else await locator.press('Enter')
            }
            return { ok: true, summary: `Typed ${text.length} chars`, data: { url: ctx.page.url(), submitted: Boolean(submit) } }
          })
        }
        case 'browser_press_key': {
          const key = readString(args, 'key')
          if (!key) throw new BrowserToolError('INVALID_ARGS', 'key is required')
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async ({ page }) => {
            await page.keyboard.press(key)
            await page.waitForTimeout(100)
            return { ok: true, summary: `Pressed ${key}`, data: { url: page.url() } }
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
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async ({ page }) => {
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
          const loadState = readString(args, 'loadState')
          const timeoutMs = readNumber(args, 'timeoutMs', WAIT_TIMEOUT_MS, 100, MAX_WAIT_TIMEOUT_MS)
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            if (readString(args, 'ref')) {
              const locator = await locatorForAction(ctx.page, ctx.record.id, args, false)
              await locator.waitFor({ state: 'visible', timeout: timeoutMs })
              return { ok: true, summary: 'Element is visible', data: { url: ctx.page.url() } }
            }
            if (text) {
              await ctx.page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: timeoutMs })
              return { ok: true, summary: `Text appeared: ${text.slice(0, 80)}`, data: { url: ctx.page.url() } }
            }
            if (loadState === 'load' || loadState === 'domcontentloaded' || loadState === 'networkidle') {
              await ctx.page.waitForLoadState(loadState, { timeout: timeoutMs })
              return { ok: true, summary: `Reached ${loadState}`, data: { url: ctx.page.url() } }
            }
            throw new BrowserToolError('INVALID_ARGS', 'Provide text, ref or loadState')
          })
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
              if (!deps.panel.isTabVisible(ctx.record.id)) throw new BrowserToolError('SCREENSHOT_UNAVAILABLE_WHILE_COLLAPSED', 'The tab is hidden; bring it into the panel/rail to capture a screenshot.')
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
              }
            }
            const record = deps.panel.createAgentTab({ projectId: input.projectId, scopeId: scopeIdOf(input), threadId: input.threadId, url: decision?.ok ? decision.url.toString() : undefined })
            activeByScope.set(scopeKeyOf(input), record.id)
            deps.panel.setActive(record.id)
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
                touchScope(input)
              }
              const page = await bridge.resolvePage(record.id).catch(() => null)
              const title = page ? (await page.title().catch(() => '')).trim() : record.title
              return { ok: true, summary: `Switched to ${title || shortUrl(record.url)}`, data: { url: record.url, tabs: listScopeTabs(input) } }
            }
            deps.panel.closeTab(record.id)
            snapshots.dropTab(record.id)
            if (activeByScope.get(scopeKeyOf(input)) === record.id) activeByScope.delete(scopeKeyOf(input))
            requestStatus()
            return { ok: true, summary: 'Tab closed', data: { tabs: listScopeTabs(input) } }
          }
          if (args.all === true) {
            // 跨 scope 只读发现：列出元数据，操作仍需显式 tabId 并走审批。
            const all = deps.panel.listTabs().map((record) => ({
              id: record.id,
              owner: record.owner,
              ...(record.projectId ? { projectId: record.projectId } : {}),
              title: record.title,
              url: record.url,
              active: [...activeByScope.values()].includes(record.id),
            }))
            return {
              ok: true,
              summary: `${all.length} tab(s) across owners`,
              detail: all.map((tab) => `${tab.owner === 'agent' ? '[agent]' : '[user] '} ${tab.id} · ${tab.title || '(untitled)'} · ${shortUrl(tab.url)}`).join('\n'),
              data: { tabs: all },
            }
          }
          const tabs = listScopeTabs(input)
          return { ok: true, summary: `${tabs.length} tab(s)`, detail: tabs.map((tab) => `${tab.active ? '*' : ' '} ${tab.id} · ${tab.title || '(untitled)'} · ${shortUrl(tab.url)}`).join('\n'), data: { tabs } }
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
              context: { projectId: input.projectId, threadId: input.threadId, browserAction: { risk: risk.level, steps: total } },
            })
            if (!decision.approved) return { ok: false, code: 'ACTION_FAILED', summary: 'The browser action was rejected.', error: 'Rejected by the user.' }
          }
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const startedAt = Date.now()
            const outcome = await executeBrowserSteps(
              {
                page: ctx.page,
                snapshotId: normalized.snapshotId,
                timeoutMs: normalized.limits.timeoutMs,
                maxSteps: normalized.limits.maxSteps,
                startedAt,
                resolveRef: (snapshotId, ref) => resolveSnapshotLocator(ctx.page, ctx.record.id, snapshotId, ref),
                navigate: panelNavigate(input, ctx),
              },
              normalized.steps,
            )
            await guardPage(ctx.page, input.projectPath)
            const lines = outcome.steps.map((step, index) => `${index + 1}. ${step.action} · ${step.summary} · ${formatDuration(step.durationMs)}`)
            const detail = [`URL: ${outcome.finalUrl}`, `Title: ${outcome.title || '(untitled)'}`, `risk: L${risk.level}`, '', ...lines, ...(outcome.error ? ['', `FAILED at step ${outcome.failedStep}: ${outcome.error}`] : [])].join('\n')
            const image = outcome.screenshots.length > 0 ? encodeScreenshot(outcome.screenshots[outcome.screenshots.length - 1], cfg) : undefined
            return {
              ok: outcome.ok,
              summary: outcome.ok ? `${outcome.steps.length} step(s) · ${shortUrl(outcome.finalUrl)}` : `Failed at step ${outcome.failedStep}: ${outcome.error}`,
              detail,
              data: { url: outcome.finalUrl, title: outcome.title, steps: outcome.steps, failedStep: outcome.failedStep, risk: risk.level, ...(outcome.error ? { error: outcome.error } : {}) },
              ...(outcome.error ? { error: outcome.error, code: outcome.code ?? 'ACTION_FAILED' } : {}),
              ...(image ? { image: { ...image, label: outcome.title || 'steps screenshot' } } : {}),
            }
          })
        }
        case 'browser_run': {
          if (!cfg.trustedMode) return { ok: false, code: 'EVAL_DISABLED', summary: 'browser_run requires trusted mode in settings.', error: 'Trusted mode is disabled.' }
          const code = typeof args.code === 'string' ? args.code : ''
          const timeoutMs = readNumber(args, 'timeoutMs', 30_000, 1_000, 120_000)
          // 脚本行为宿主无法逐步审计：逐条确认档按 L2 整体询问一次。
          if (deps.getCommandPolicy() === 'ask') {
            const decision = await deps.approvals.request({
              source: 'app-tool',
              kind: 'command',
              command: '执行受信模式浏览器脚本（脚本内点击/提交可能产生外部副作用）',
              cwd: input.projectPath,
              timeoutSec: 0,
              context: { projectId: input.projectId, threadId: input.threadId, browserAction: { risk: 2 } },
            })
            if (!decision.approved) return { ok: false, code: 'ACTION_FAILED', summary: 'The browser script was rejected.', error: 'Rejected by the user.' }
          }
          return await runAction(input, { tabId: readString(args, 'tabId') || undefined }, async (ctx) => {
            const startedAt = Date.now()
            const outcome = await executeBrowserRun({ code, page: ctx.page, navigate: panelNavigate(input, ctx), timeoutMs })
            await guardPage(ctx.page, input.projectPath)
            const result = outcome.result as { base64?: string; mimeType?: string } | undefined
            const image = result?.base64 ? encodeScreenshot(Buffer.from(result.base64, 'base64'), cfg) : undefined
            // base64 已经变成图片消息，别再把整串塞回上下文。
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
      requestStatus()
    }
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queueTail.then(task, task)
    queueTail = run.catch(() => undefined)
    return run
  }

  function executeTool(input: BrowserAgentToolInput): Promise<BrowserToolOutcome> {
    return enqueue(() => executeToolInternal(input))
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
    for (const timer of idleTimers.values()) clearTimeout(timer)
    idleTimers.clear()
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = null
    snapshots.clear()
    await bridge.disconnect()
  }

  return {
    executeTool,
    getStatus,
    focusAgentWindow,
    cleanupOnQuit,
  }
}

export type BrowserAgentService = ReturnType<typeof createBrowserAgentService>
