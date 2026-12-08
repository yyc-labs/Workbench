import type { BrowserPanelAnnotation } from '../../shared/browserPanel/annotation'
import { browserAnnotationLabel, buildBrowserPanelAnnotationContext } from '../../shared/browserPanel/annotation'
import type { LocalAgentContextNote } from '../../shared/localAgent/types'

/**
 * 浏览器上下文（网页标注 / 标签页）→ Agent 输入框的通道。
 *
 * 右栏浏览器 tab 与输入框不在同一条 props 链上（rail 里还隔了多层面板），
 * 这里用一个窗口级自定义事件把「用户点了发给 Agent」交给页面消费，
 * 与 AGENT_RAIL_OPEN_BROWSER_EVENT 同一套做法。
 *
 * 浏览器面板也能从代码页（悬浮形态）打开，那时 Agent 页并没有挂载：
 * 未被消费的备注先排队，等 Agent 页挂载时再补进输入框，不静默丢用户的操作。
 */
export const BROWSER_CONTEXT_NOTES_EVENT = 'app:agent-browser-context-notes'

export interface BrowserContextNotesDetail {
  notes: LocalAgentContextNote[]
  /** 页面的监听器置 true：已有输入框接住了这批备注，不需要排队。 */
  consumed?: boolean
}

/** 尚未被任何 Agent 页消费的备注（同 id 去重，只保留最近若干条）。 */
let pendingNotes: LocalAgentContextNote[] = []
const MAX_PENDING_NOTES = 20

function mergeNotes(current: LocalAgentContextNote[], incoming: LocalAgentContextNote[]): LocalAgentContextNote[] {
  const seen = new Set(current.map((note) => note.id))
  const merged = [...current]
  for (const note of incoming) {
    if (seen.has(note.id)) continue
    seen.add(note.id)
    merged.push(note)
  }
  return merged.slice(-MAX_PENDING_NOTES)
}

function annotationHost(annotation: BrowserPanelAnnotation): string {
  try {
    return annotation.url ? new URL(annotation.url).host : ''
  } catch {
    return annotation.url
  }
}

/** 单条网页标注 → 消息上下文备注。正文与主进程提示共用同一份拼装函数。 */
export function annotationToContextNote(annotation: BrowserPanelAnnotation): LocalAgentContextNote {
  const host = annotationHost(annotation)
  return {
    id: `annotation:${annotation.id}`,
    kind: 'browser-annotation',
    title: browserAnnotationLabel(annotation),
    text: [host ? `Page: ${annotation.title || host} (${host})` : '', buildBrowserPanelAnnotationContext(annotation)].filter(Boolean).join('\n'),
  }
}

/** 浏览器标签页 → 消息上下文备注：带上 tabId，Agent 的浏览器工具可直接按它操作。 */
export function browserTabToContextNote(tab: { id: string; url: string; title: string }): LocalAgentContextNote {
  const title = tab.title || tab.url || tab.id
  return {
    id: `tab:${tab.id}`,
    kind: 'browser-tab',
    title,
    text: [`URL: ${tab.url || '(blank tab)'}`, `tabId: ${tab.id}`, 'The browser tools accept this tabId directly; operate this tab without opening a new one.'].join('\n'),
  }
}

/** 把标签上已有的网页标注并进上下文备注：Agent 一收到标签就知道用户已经标了哪些位置。 */
export function appendAnnotationsToContextNote(note: LocalAgentContextNote, annotations: BrowserPanelAnnotation[]): LocalAgentContextNote {
  if (note.kind !== 'browser-tab' || annotations.length === 0) return note
  const lines = annotations.map((annotation, index) => {
    const quote = annotation.note || annotation.text || '(the user only marked this element)'
    return `${index + 1}. ${annotation.selector || annotation.tag || '(unknown element)'} — "${quote}"`
  })
  const block = [`Annotations on this tab (${annotations.length}, the user marked these spots):`, ...lines].join('\n')
  return { ...note, text: `${note.text}\n\n${block}` }
}

/** 从上下文备注反查标签 id：id 前缀是约定，正文里的 `tabId:` 兼作兵底。 */
export function browserTabIdFromContextNote(note: LocalAgentContextNote): string | null {
  if (note.kind !== 'browser-tab') return null
  if (note.id.startsWith('tab:')) {
    const tabId = note.id.slice(4).trim()
    if (tabId) return tabId
  }
  const matched = /^tabId:\s*(\S+)$/m.exec(note.text)
  return matched ? matched[1] : null
}

/** 从上下文备注取回页面地址：标签已关时用它重新打开同一个页面。 */
export function browserUrlFromContextNote(note: LocalAgentContextNote): string | null {
  const matched = /^URL:\s*(\S.*)$/m.exec(note.text)
  const url = matched ? matched[1].trim() : ''
  return url && /^(https?|file|yyc-workbench):\/\//i.test(url) ? url : null
}

/** 右栏 → 页面：把一组上下文备注交给输入框（没有输入框时先排队），返回是否当场送达。 */
export function requestAgentContextNotes(notes: LocalAgentContextNote[]): boolean {
  if (typeof window === 'undefined' || notes.length === 0) return false
  const detail: BrowserContextNotesDetail = { notes }
  window.dispatchEvent(new CustomEvent<BrowserContextNotesDetail>(BROWSER_CONTEXT_NOTES_EVENT, { detail }))
  if (detail.consumed) return true
  pendingNotes = mergeNotes(pendingNotes, notes)
  return false
}

/** Agent 页挂载时取走还没人接的备注（取完即清空）。 */
export function consumePendingContextNotes(): LocalAgentContextNote[] {
  const notes = pendingNotes
  pendingNotes = []
  return notes
}

/** 页面侧读取事件载荷：只接受结构正确的备注，并标记这批备注已被消费。 */
export function readBrowserContextNotes(event: Event): LocalAgentContextNote[] {
  const detail = (event as CustomEvent<BrowserContextNotesDetail>).detail
  const notes = detail?.notes
  if (!Array.isArray(notes)) return []
  const valid = notes.filter((note): note is LocalAgentContextNote => Boolean(note) && typeof note.id === 'string' && typeof note.title === 'string' && typeof note.text === 'string' && note.text.trim().length > 0)
  if (valid.length > 0) detail.consumed = true
  return valid
}
