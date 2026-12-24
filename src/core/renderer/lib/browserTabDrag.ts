/**
 * 浏览器标签条 → Agent 输入框的拖拽载荷。
 *
 * 和文件树拖拽（code.treeDrag）同一套约定：只传轻量 JSON（标签 id / 地址 / 标题），
 * 不传 DOM 与 File 对象；拖拽期间在 <html> 上留一个标记，dragover 阶段读不到自定义
 * MIME 时落点仍能认出「这是浏览器标签拖拽」。
 */
export const BROWSER_TAB_DRAG_MIME = 'application/x-yworkbench-browser-tab'

const BROWSER_TAB_DRAG_ATTRIBUTE = 'data-browser-tab-drag'
let dragEndCleanupBound = false

export interface BrowserTabDragPayload {
  tabId: string
  url: string
  title: string
}

export function beginBrowserTabDrag(): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute(BROWSER_TAB_DRAG_ATTRIBUTE, '')
  if (!dragEndCleanupBound && typeof window !== 'undefined') {
    dragEndCleanupBound = true
    // 拖到任何落点结束/取消都清标记，避免残留影响后续普通文本拖拽。
    window.addEventListener('dragend', endBrowserTabDrag, true)
    window.addEventListener('drop', endBrowserTabDrag, true)
  }
}

export function endBrowserTabDrag(): void {
  if (typeof document === 'undefined') return
  document.documentElement.removeAttribute(BROWSER_TAB_DRAG_ATTRIBUTE)
}

export function isBrowserTabDragActive(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.hasAttribute(BROWSER_TAB_DRAG_ATTRIBUTE)
}

type DataTransferLike = {
  effectAllowed?: string
  setData: (format: string, value: string) => void
  getData: (format: string) => string
}

export function writeBrowserTabDrag(dataTransfer: DataTransferLike, tab: { id: string; url: string; title: string }): boolean {
  if (!tab.id) return false
  const payload: BrowserTabDragPayload = { tabId: tab.id, url: tab.url, title: tab.title }
  beginBrowserTabDrag()
  // 标签条内要允许排序（move），拖到 Agent 输入框仍按 copy 处理。
  dataTransfer.effectAllowed = 'copyMove'
  dataTransfer.setData(BROWSER_TAB_DRAG_MIME, JSON.stringify(payload))
  // text/plain 兜底：拖到本应用之外的落点时仍是一段可读的标题 + 地址。
  dataTransfer.setData('text/plain', tab.title ? `${tab.title}\n${tab.url}` : tab.url)
  return true
}

/** 读取拖拽载荷；不是浏览器标签拖拽时返回 null，由落点继续按其他类型分流。 */
export function readBrowserTabDrag(dataTransfer: DataTransferLike | null | undefined): BrowserTabDragPayload | null {
  if (!dataTransfer) return null
  const encoded = dataTransfer.getData(BROWSER_TAB_DRAG_MIME)
  if (!encoded) return null
  try {
    const parsed: unknown = JSON.parse(encoded)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    const tabId = typeof record.tabId === 'string' ? record.tabId.trim() : ''
    if (!tabId) return null
    return {
      tabId,
      url: typeof record.url === 'string' ? record.url : '',
      title: typeof record.title === 'string' ? record.title : '',
    }
  } catch {
    return null
  }
}
