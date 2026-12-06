/**
 * 页面文字（非输入框、非编辑器）右键卡片的公共逻辑：判定目标能不能接管、读选区正文与行框、
 * 判断右键点是否落在选区上。判定拆成纯函数，DOM 只在读取选区那几个适配函数里碰，方便单测。
 */

import { TEXT_MENU_EXCLUDED_SURFACE_SELECTOR } from './textInputContextMenu'

/** 行框命中容差：行框紧贴字形，留几像素避免行高取整刚好擦边。 */
export const TEXT_SELECTION_HIT_TOLERANCE = 3

/** 已经弹出的文本卡片（输入框卡片 / 页面文字卡片）：点在上面不再叠一张。 */
export const TEXT_MENU_CARD_SELECTOR = '[data-text-input-context-menu], [data-text-selection-context-menu]'

/** 这些元素上的 blur 会触发各自的提交/校验链路，复制动作不该顺带惊动它们。 */
export const FOCUS_KEEP_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]'

/** 右键按下到弹出菜单之间位移超过这个距离，就当成右键手势而不是右键点击。 */
export const RIGHT_GESTURE_DRAG_THRESHOLD = 8

/** 视口坐标下的矩形（Range.getClientRects 的尺寸子集）。 */
export type ViewportRect = {
  left: number
  top: number
  right: number
  bottom: number
}

export type ViewportPoint = {
  x: number
  y: number
}

export type TextSelectionTargetDescriptor = {
  /** input / textarea / select：文本交互由 TextInputContextMenuHost 接管。 */
  isFormControl: boolean
  /** contenteditable 富文本编辑器（含其子节点）：编辑器自己实现右键菜单。 */
  isEditable: boolean
  /** 位于代码编辑器 / 终端 / 显式声明退出的容器内。 */
  insideExcludedSurface: boolean
  /** 点在自己家的右键卡片上（卡片是 portal，可能盖在选区上）：不再重新弹一张。 */
  insideMenuCard: boolean
}

export type TextSelectionSnapshot = {
  /** selection.toString() 原文，收敛交给 normalizeSelectionText。 */
  text: string
  /** 选区所有行框，跨行选区会命中多行。 */
  rects: ViewportRect[]
}

/** 各类目标都有自己该走的路，页面文字卡片不接管。 */
export function shouldSkipTextSelectionTarget(descriptor: TextSelectionTargetDescriptor): boolean {
  return descriptor.isFormControl || descriptor.isEditable || descriptor.insideExcludedSurface || descriptor.insideMenuCard
}

export function describeTextSelectionTarget(element: Element | null): TextSelectionTargetDescriptor | null {
  if (!element) return null
  const tagName = element.tagName.toUpperCase()
  return {
    isFormControl: tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT',
    // isContentEditable 会向子节点继承，编辑区内部的段落也能识别出来。
    isEditable: Boolean((element as HTMLElement).isContentEditable),
    insideExcludedSurface: Boolean(element.closest(TEXT_MENU_EXCLUDED_SURFACE_SELECTOR)),
    insideMenuCard: Boolean(element.closest(TEXT_MENU_CARD_SELECTOR)),
  }
}

/** 右键按下的起点：右键手势与右键菜单共用这一次按下，靠位移区分「点」还是「滑」。 */
export type RightPressTrace = ViewportPoint

/**
 * 手势为主：右键按下后拖过一段距离，说明用户在做右键手势（滑动切页 / 开合终端等），
 * 这次 contextmenu 不该再弹文本卡片，把手势交回给手势导航器。
 */
export function isRightGestureDrag(trace: RightPressTrace | null, point: ViewportPoint, threshold = RIGHT_GESTURE_DRAG_THRESHOLD): boolean {
  if (!trace) return false
  return Math.hypot(point.x - trace.x, point.y - trace.y) > threshold
}

/** 跨块选区的 toString 会带出首尾换行与不换行空格，复制只需要正文；纯空白选区按没选中处理。 */
export function normalizeSelectionText(text: string): string {
  return text.replace(/\u00a0/g, ' ').trim()
}

/** 右键点是否落在选区的某一行框上（跨行选区命中任意一行即可）。 */
export function isPointInsideSelectionRects(rects: readonly ViewportRect[], point: ViewportPoint, tolerance = TEXT_SELECTION_HIT_TOLERANCE): boolean {
  return rects.some((rect) => point.x >= rect.left - tolerance && point.x <= rect.right + tolerance && point.y >= rect.top - tolerance && point.y <= rect.bottom + tolerance)
}

/**
 * 卡片弹不弹的最终判定：选中正文非空，且右键点落在选区上（右键到别处说明用户在操作别的目标，
 * 不能弹一张「复制上次选区」的卡片）。返回要复制的文本，不弹时返回 null。
 */
export function resolveTextSelectionMenuText(snapshot: TextSelectionSnapshot, point: ViewportPoint, tolerance = TEXT_SELECTION_HIT_TOLERANCE): string | null {
  const text = normalizeSelectionText(snapshot.text)
  if (!text) return null
  if (!isPointInsideSelectionRects(snapshot.rects, point, tolerance)) return null
  return text
}

/** 读当前 window 选区：折叠、跨多个 range 都按「所有 range 的行框」处理，读不到返回 null。 */
export function readDocumentTextSelection(selection: Selection | null): TextSelectionSnapshot | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const rects: ViewportRect[] = []
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index)
    for (const rect of Array.from(range.getClientRects())) {
      // 空行框（换行符本身）没有可点的面积，命中判定用不上。
      if (rect.width <= 0 || rect.height <= 0) continue
      rects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
    }
  }
  if (rects.length === 0) return null
  return { text: selection.toString(), rects }
}

/** 写纯文本剪贴板：拿不到 clipboard API 时静默放弃，不让右键卡片抛错。 */
export function writeClipboardText(text: string): void {
  if (!text) return
  const clipboard = navigator.clipboard
  if (!clipboard) return
  void clipboard.writeText(text).catch(() => undefined)
}

/**
 * 复制完把这次操作收干净：清掉页面选区（否则复制完文字还留着一片高亮，看着像还聚焦在上面），
 * 再把焦点从承载选区的元素上拿掉。
 * 表单控件与富文本编辑器除外：它们 blur 会触发保存/校验，复制不该顺带惊动它们。
 * 用鸭子类型而不是 instanceof，单测可以在没有 DOM 的环境里跑。
 */
export function releaseSelectionFocus(selection: Selection | null, activeElement: Element | null): void {
  try {
    selection?.removeAllRanges()
  } catch {
    // 选区只读或已失效：清不掉就算了，复制本身已经完成。
  }
  const active = activeElement as HTMLElement | null
  if (!active || typeof active.blur !== 'function') return
  if (typeof active.closest === 'function' && active.closest(FOCUS_KEEP_SELECTOR)) return
  active.blur()
}
