import type { WebContents } from 'electron'
import { BROWSER_PANEL_ANNOTATIONS_PER_TAB_MAX, BROWSER_PANEL_ANNOTATION_NOTE_MAX, type BrowserPanelAnnotation, type BrowserPanelAnnotationLabels, normalizeBrowserPanelAnnotation } from '../../../shared/browserPanel/annotation'
import type { BrowserPanelAnnotationEvent } from '../../../shared/browserPanel/types'
import { IPC } from '../ipc'
import { buildBrowserAnnotationLocateScript, buildBrowserAnnotationRemoveScript, buildBrowserAnnotationStartScript, buildBrowserAnnotationStopScript } from './annotation-script'

/**
 * 网页标注的主进程侧状态机：
 * - 只有受管标签（面板 / Agent 视图）能进入标注模式；
 * - 页面脚本上报的载荷统一在这里做长度/类型校验，再转发给渲染层；
 * - 导航/关标签会自动结束标注模式，避免浮层残留在新页面上。
 *
 * 标注列表本身不落主进程：它属于当前窗口的界面状态，渲染层 store 持有。
 */

const ANNOTATION_ACCENT = '#3b82f6'

export interface BrowserAnnotationControllerDeps {
  getWebContents: (tabId: string) => WebContents | null
  /** 标签当前地址与标题：作为标注的服务端事实来源，页面自报的 URL 不采信。 */
  getTabInfo: (tabId: string) => { url: string; title: string } | null
  emit: (channel: string, payload: unknown) => void
}

export function createBrowserAnnotationController(deps: BrowserAnnotationControllerDeps) {
  /** 正在标注模式中的标签。 */
  const active = new Set<string>()
  /**
   * 每个标签的标注列表：主进程才是权威（Agent 工具要能按 tabId 读到），
   * 渲染层 store 只是同一批数据的一份镜像（created / removed 事件同步）。
   */
  const annotations = new Map<string, BrowserPanelAnnotation[]>()

  function emitEvent(event: BrowserPanelAnnotationEvent): void {
    deps.emit(IPC.BROWSER_PANEL_ANNOTATION, event)
  }

  function runScript(tabId: string, script: string): Promise<unknown> | null {
    const wc = deps.getWebContents(tabId)
    if (!wc || wc.isDestroyed()) return null
    return wc.executeJavaScript(script, true).catch(() => undefined)
  }

  async function start(tabId: string, labels: BrowserPanelAnnotationLabels): Promise<boolean> {
    const wc = deps.getWebContents(tabId)
    if (!wc || wc.isDestroyed() || !deps.getTabInfo(tabId)) return false
    // 已有标注随浮层一起恢复：重新进入标注模式也能看到之前的编号标记并点开回看。
    const existing = list(tabId).map((item) => ({ id: item.id, selector: item.selector, tag: item.tag, text: item.text, note: item.note, rect: item.rect }))
    const script = buildBrowserAnnotationStartScript({ ...labels, accent: ANNOTATION_ACCENT, ...(existing.length > 0 ? { existing } : {}) })
    try {
      const result = await wc.executeJavaScript(script, true)
      if (result === undefined || result === null) return false
    } catch {
      return false
    }
    active.add(tabId)
    return true
  }

  async function stop(tabId: string, reason: 'user' | 'navigated' | 'unavailable' = 'user'): Promise<boolean> {
    const wasActive = active.delete(tabId)
    await runScript(tabId, buildBrowserAnnotationStopScript())
    if (wasActive) emitEvent({ type: 'exited', tabId, reason })
    return true
  }

  /** 页面内定位已有标注：滚到元素并脉冲高亮（不要求标注模式还开着）。 */
  async function focus(tabId: string, target: { annotationId: string; selector: string; tag?: string; text?: string; rect: { x: number; y: number; width: number; height: number } }): Promise<boolean> {
    if (!target.annotationId && !target.selector) return false
    await runScript(tabId, buildBrowserAnnotationLocateScript({ ...target, accent: ANNOTATION_ACCENT }))
    return true
  }

  /** 删除标注：页内标记与两边的列表同步消失（Agent 侧下一次读也看不到了）。 */
  async function remove(tabId: string, annotationId: string): Promise<boolean> {
    if (!annotationId) return false
    const list = annotations.get(tabId)
    if (list) {
      const next = list.filter((item) => item.id !== annotationId)
      if (next.length > 0) annotations.set(tabId, next)
      else annotations.delete(tabId)
    }
    await runScript(tabId, buildBrowserAnnotationRemoveScript(annotationId))
    emitEvent({ type: 'removed', tabId, annotationId })
    return true
  }

  /** 标签上的全部标注（按创建顺序）：browser_tabs / browser_snapshot 与渲染层共用。 */
  function list(tabId: string): BrowserPanelAnnotation[] {
    return [...(annotations.get(tabId) ?? [])]
  }

  /** 页面脚本 → 主进程：校验后转发给渲染层。 */
  function submit(tabId: string, raw: unknown): BrowserPanelAnnotation | null {
    if (!tabId) return null
    const info = deps.getTabInfo(tabId)
    if (!info) return null
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const parsed = normalizeBrowserPanelAnnotation(
      {
        ...record,
        id: typeof record.id === 'string' && record.id.trim() ? record.id : `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        url: info.url,
        title: info.title,
        createdAt: Date.now(),
      },
      tabId,
    )
    if (!parsed) return null
    const list = annotations.get(tabId) ?? []
    list.push(parsed)
    // 超出上限：只留最新的，旧标注的页内标记一并清掉。
    while (list.length > BROWSER_PANEL_ANNOTATIONS_PER_TAB_MAX) {
      const dropped = list.shift()
      if (dropped) void runScript(tabId, buildBrowserAnnotationRemoveScript(dropped.id))
    }
    annotations.set(tabId, list)
    emitEvent({ type: 'created', tabId, annotation: parsed })
    return parsed
  }

  /** 页面脚本 → 主进程：改一条已有标注的备注（编号气泡里直接编辑）。 */
  function updateNote(tabId: string, raw: unknown): BrowserPanelAnnotation | null {
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const annotationId = typeof record.id === 'string' ? record.id.trim() : ''
    if (!tabId || !annotationId) return null
    const list = annotations.get(tabId)
    const index = list ? list.findIndex((item) => item.id === annotationId) : -1
    if (!list || index < 0) return null
    const note = typeof record.note === 'string' ? record.note.slice(0, BROWSER_PANEL_ANNOTATION_NOTE_MAX) : ''
    const next: BrowserPanelAnnotation = { ...list[index], note: note.replace(/\s+/g, ' ').trim() }
    list[index] = next
    emitEvent({ type: 'updated', tabId, annotation: next })
    return next
  }

  /** 主框架导航：页面已经换了，浮层与标记都没了，标注模式必须一起结束。 */
  function handleNavigated(tabId: string): void {
    annotations.delete(tabId)
    if (!active.delete(tabId)) return
    emitEvent({ type: 'exited', tabId, reason: 'navigated' })
  }

  function handleClosed(tabId: string): void {
    active.delete(tabId)
    annotations.delete(tabId)
  }

  function isActive(tabId: string): boolean {
    return active.has(tabId)
  }

  function dispose(): void {
    active.clear()
    annotations.clear()
  }

  return { start, stop, focus, remove, list, submit, updateNote, handleNavigated, handleClosed, isActive, dispose }
}

export type BrowserAnnotationController = ReturnType<typeof createBrowserAnnotationController>
