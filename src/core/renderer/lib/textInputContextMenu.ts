/**
 * 文本输入框右键卡片的公共逻辑：判定目标元素、读写选区、按选区替换文本。
 * 判定拆成「描述符 + 纯函数」两步，读取与写入留在最后的 DOM 适配函数里，方便单测覆盖类型白名单与排除规则。
 */

/** 输入框声明自己能接收附件粘贴时使用的属性名；值只作来源标识，便于调试定位。 */
export const TEXT_INPUT_ATTACHMENT_ACCEPT_ATTR = 'data-paste-attachments'

/** 卡片把剪贴板里的图片/文件交给具体输入框处理时派发的事件名（冒泡，可取消）。 */
export const TEXT_INPUT_PASTE_ATTACHMENT_EVENT = 'ide:text-input-paste-attachment'

/** 单独关掉某个输入框（或它的容器）的右键卡片。 */
export const TEXT_INPUT_MENU_OPT_OUT_SELECTOR = '[data-text-context-menu="off"]'

/**
 * 这些容器里的文本各有自己的右键菜单或输入语义：
 * 代码编辑器 / 终端 / 显式声明退出的元素，输入框卡片与页面文字卡片都不接管。
 */
export const TEXT_MENU_EXCLUDED_SURFACE_SELECTOR = `.monaco-editor, .xterm, ${TEXT_INPUT_MENU_OPT_OUT_SELECTOR}`

/** 支持选区语义的 input 类型；number/date 等浏览器不提供 caret，继续交给原生 Ctrl+V。 */
const TEXT_LIKE_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'password'])

export type TextInputTargetDescriptor = {
  tagName: 'INPUT' | 'TEXTAREA'
  /** input 的 type 属性原文；textarea 恒为 null。 */
  inputType: string | null
  disabled: boolean
  readOnly: boolean
  /** 位于代码编辑器 / 终端等自带右键菜单的容器内。 */
  insideExcludedSurface: boolean
  /** 元素自身或祖先显式声明不接管右键。 */
  optedOut: boolean
}

export type TextSelectionSnapshot = {
  start: number
  end: number
  text: string
}

export type TextEditResult = {
  value: string
  /** 编辑后的光标位置（插入文本结尾）。 */
  caret: number
}

export type ClipboardSnapshot = {
  text: string
  filePaths: string[]
  imageBase64: string | null
}

/** 附件粘贴事件载荷：图片已转成 File，文件仍是绝对路径，由具体输入框决定怎么挂载。 */
export type TextInputPasteAttachmentDetail = {
  images: File[]
  filePaths: string[]
}

/** 只有能定位光标的单行/多行文本框才接管：其它 input 类型没有 caret，替换选区会算错位置。 */
export function isTextEditingTarget(descriptor: TextInputTargetDescriptor): boolean {
  if (descriptor.disabled) return false
  if (descriptor.insideExcludedSurface || descriptor.optedOut) return false
  if (descriptor.tagName === 'TEXTAREA') return true
  const inputType = (descriptor.inputType ?? 'text').trim().toLowerCase() || 'text'
  return TEXT_LIKE_INPUT_TYPES.has(inputType)
}

export function describeTextInputTarget(element: Element | null): TextInputTargetDescriptor | null {
  if (!element) return null
  const tagName = element.tagName.toUpperCase()
  if (tagName !== 'INPUT' && tagName !== 'TEXTAREA') return null
  const input = element as HTMLInputElement
  return {
    tagName,
    inputType: tagName === 'INPUT' ? element.getAttribute('type') : null,
    disabled: Boolean(input.disabled),
    readOnly: Boolean(input.readOnly),
    insideExcludedSurface: Boolean(element.closest(TEXT_MENU_EXCLUDED_SURFACE_SELECTOR)),
    optedOut: Boolean(element.closest(TEXT_INPUT_MENU_OPT_OUT_SELECTOR)),
  }
}

export function readTextSelection(element: HTMLInputElement | HTMLTextAreaElement): TextSelectionSnapshot {
  const value = element.value ?? ''
  let start = value.length
  let end = value.length
  try {
    // 少数类型（email 等）不暴露 caret：退回「末尾插入」，不让选区 API 抛错打断右键。
    start = element.selectionStart ?? value.length
    end = element.selectionEnd ?? value.length
  } catch {
    start = value.length
    end = value.length
  }
  const from = Math.max(0, Math.min(start, end))
  const to = Math.max(from, Math.max(start, end))
  return { start: from, end: to, text: value.slice(from, to) }
}

/** 纯函数版本的「按选区替换」：越界与非法值统一夹到正文范围内，便于单测。 */
export function applyTextEdit({ value, start, end, text }: { value: string; start: number; end: number; text: string }): TextEditResult {
  const length = value.length
  const rawFrom = Number.isFinite(start) ? start : length
  const rawTo = Number.isFinite(end) ? end : length
  const from = Math.max(0, Math.min(Math.min(rawFrom, rawTo), length))
  const to = Math.max(from, Math.min(Math.max(rawFrom, rawTo), length))
  return { value: `${value.slice(0, from)}${text}${value.slice(to)}`, caret: from + text.length }
}

/**
 * 用原生 value setter 写值再派发 input 事件：React 受控组件靠 value tracker 判定变化，
 * 直接赋值会被当成「没变」而丢掉 onChange，光标也就落不回去。
 */
function writeNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter) setter.call(element, value)
  else element.value = value
}

export function replaceTextSelection(element: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const selection = readTextSelection(element)
  const edit = applyTextEdit({ value: element.value ?? '', start: selection.start, end: selection.end, text })
  element.focus()
  writeNativeValue(element, edit.value)
  try {
    element.setSelectionRange(edit.caret, edit.caret)
  } catch {
    // 极少数类型不支持选区定位：正文已经写好，光标交给浏览器默认处理。
  }
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

export function selectAllTextInput(element: HTMLInputElement | HTMLTextAreaElement): void {
  element.focus()
  try {
    element.select()
  } catch {
    try {
      element.setSelectionRange(0, (element.value ?? '').length)
    } catch {
      // 忽略：不支持选区定位的类型保持原样。
    }
  }
}

/** 一次性读出剪贴板的三种可用形态，交给 resolvePasteIntent 判定优先级。 */
export function readClipboardSnapshot(): ClipboardSnapshot {
  const api = typeof window === 'undefined' ? null : window.electronAPI
  return {
    text: api?.readClipboardText?.() ?? '',
    filePaths: api?.readClipboardFilePaths?.() ?? [],
    imageBase64: api?.readClipboardImagePngBase64?.() ?? null,
  }
}

/**
 * 卡片「粘贴」的意图判定（纯函数）：文件路径优先——资源管理器复制文件时文本形态是文件名，
 * 先当文本会丢掉附件；其次文本；最后才是图片。
 * 只有声明了附件能力的输入框才把图片当意图，否则置灰，避免点了没反应。
 */
export type PasteIntent = { kind: 'filePaths'; filePaths: string[] } | { kind: 'text'; text: string } | { kind: 'image'; imageBase64: string } | { kind: 'none' }

export function resolvePasteIntent(snapshot: ClipboardSnapshot, acceptsAttachments: boolean): PasteIntent {
  if (snapshot.filePaths.length > 0) return { kind: 'filePaths', filePaths: snapshot.filePaths }
  if (snapshot.text.length > 0) return { kind: 'text', text: snapshot.text }
  if (acceptsAttachments && snapshot.imageBase64) return { kind: 'image', imageBase64: snapshot.imageBase64 }
  return { kind: 'none' }
}

/** 卡片「粘贴」是否可用：有意图就有内容，否则置灰。 */
export function hasPasteableContent(snapshot: ClipboardSnapshot, acceptsAttachments: boolean): boolean {
  return resolvePasteIntent(snapshot, acceptsAttachments).kind !== 'none'
}

/** 剪贴板截图（PNG base64）转成 File，交给输入框既有的附件管道压缩与落盘。 */
export function imageFileFromPngBase64(base64: string): File | null {
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return new File([bytes], `pasted-image-${Date.now()}.png`, { type: 'image/png' })
  } catch {
    return null
  }
}

/** 把附件粘进具体输入框；返回是否有输入框接住了这次粘贴。 */
export function requestAttachmentPaste(element: Element, detail: TextInputPasteAttachmentDetail): boolean {
  const event = new CustomEvent<TextInputPasteAttachmentDetail>(TEXT_INPUT_PASTE_ATTACHMENT_EVENT, {
    bubbles: true,
    cancelable: true,
    detail,
  })
  element.dispatchEvent(event)
  return event.defaultPrevented
}
