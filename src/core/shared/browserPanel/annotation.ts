/**
 * 内置浏览器的「网页标注」：用户在网页里悬停高亮某个元素、点一下写句备注，
 * 标注以结构化数据（选择器 / 元素文本 / 视口矩形 / 备注）交给 Agent。
 *
 * 运行位置：页面内脚本只负责采集，主进程只做校验与转发，标注列表存在 renderer 的 store 里。
 */

export interface BrowserPanelAnnotationRect {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserPanelAnnotation {
  id: string
  tabId: string
  /** 抓取时的页面地址与标题：页面导航后仍能说明标注落在哪一版。 */
  url: string
  title: string
  /** 用户写下的备注；允许为空（只标了位置）。 */
  note: string
  /** 目标元素的 CSS 选择器路径（尽量在页面内唯一）。 */
  selector: string
  /** 元素可读文本片段。 */
  text: string
  /** 元素标签名（小写）。 */
  tag: string
  /** 抓取时的视口矩形：标注列表的缩略展示与页面内定位都用它。 */
  rect: BrowserPanelAnnotationRect
  createdAt: number
}

/** 单标签最多保留多少条标注：超出后丢掉最早的，避免一条会话无限膨胀。 */
export const BROWSER_PANEL_ANNOTATIONS_PER_TAB_MAX = 40
export const BROWSER_PANEL_ANNOTATION_NOTE_MAX = 400
export const BROWSER_PANEL_ANNOTATION_TEXT_MAX = 240
export const BROWSER_PANEL_ANNOTATION_SELECTOR_MAX = 300
/** 标注浮层里的文案由渲染层按当前语言传入（主进程不持有 i18n）。 */
export interface BrowserPanelAnnotationLabels {
  /** 顶部提示条：「移动鼠标高亮元素 · 点击添加标注 · Esc 退出」。 */
  hint: string
  noteTitle: string
  notePlaceholder: string
  saveLabel: string
  cancelLabel: string
}
const BROWSER_PANEL_ANNOTATION_TITLE_MAX = 160
const BROWSER_PANEL_ANNOTATION_URL_MAX = 2048

function clip(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
}

function normalizeRect(value: unknown): BrowserPanelAnnotationRect {
  if (!value || typeof value !== 'object') return { x: 0, y: 0, width: 0, height: 0 }
  const record = value as Record<string, unknown>
  return {
    x: readNumber(record.x),
    y: readNumber(record.y),
    width: Math.max(0, readNumber(record.width)),
    height: Math.max(0, readNumber(record.height)),
  }
}

/** 页面脚本上报的原始载荷 → 可信标注（长度截断 + 类型校验），失败返回 null。 */
export function normalizeBrowserPanelAnnotation(value: unknown, tabId: string): BrowserPanelAnnotation | null {
  if (!value || typeof value !== 'object' || !tabId) return null
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim().slice(0, 80) : ''
  if (!id) return null
  const note = typeof record.note === 'string' ? clip(record.note, BROWSER_PANEL_ANNOTATION_NOTE_MAX) : ''
  const selector = typeof record.selector === 'string' ? record.selector.trim().slice(0, BROWSER_PANEL_ANNOTATION_SELECTOR_MAX) : ''
  const tag = typeof record.tag === 'string' ? record.tag.trim().toLowerCase().slice(0, 40) : ''
  if (!selector && !tag) return null
  return {
    id,
    tabId,
    url: typeof record.url === 'string' ? record.url.trim().slice(0, BROWSER_PANEL_ANNOTATION_URL_MAX) : '',
    title: typeof record.title === 'string' ? clip(record.title, BROWSER_PANEL_ANNOTATION_TITLE_MAX) : '',
    note,
    selector,
    text: typeof record.text === 'string' ? clip(record.text, BROWSER_PANEL_ANNOTATION_TEXT_MAX) : '',
    tag,
    rect: normalizeRect(record.rect),
    createdAt: Number.isFinite(Number(record.createdAt)) ? Math.trunc(Number(record.createdAt)) : Date.now(),
  }
}

/** 标注在界面上的短标签：备注优先，没有备注时退回元素文本/标签名。 */
export function browserAnnotationLabel(annotation: BrowserPanelAnnotation): string {
  return annotation.note || annotation.text || annotation.selector || annotation.tag || annotation.url
}

/**
 * 交给模型的多行上下文（渲染层 chip → 消息 context note，主进程原样拼进本轮 user 提示）。
 * 选择器与文字片段缺一不可：Agent 要能重新定位元素，也要能判断标注指什么。
 */
export function buildBrowserPanelAnnotationContext(annotation: BrowserPanelAnnotation): string {
  const lines = [`URL: ${annotation.url || '(unspecified)'}`]
  if (annotation.selector) lines.push(`Element: ${annotation.selector}`)
  if (annotation.tag && annotation.tag !== annotation.selector) lines.push(`Tag: ${annotation.tag}`)
  if (annotation.text) lines.push(`Element text: "${annotation.text}"`)
  const { x, y, width, height } = annotation.rect
  if (width > 0 && height > 0) lines.push(`Page rect: x=${x}, y=${y}, ${width}×${height}`)
  lines.push(annotation.note ? `User note: ${annotation.note}` : 'User note: (the user only marked this area, no comment)')
  return lines.join('\n')
}
