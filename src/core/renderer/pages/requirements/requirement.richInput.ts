import type { InlineRefToken } from './requirement.inlineRef'
import { inlineRefColorKeys, parseInlineRefs } from './requirement.inlineRef'

/**
 * 富文本输入框（contenteditable）的正文模型。
 * 胶囊是 `contenteditable=false` 的原子节点，节点上带着自己那段 Markdown（`data-ref-md`），
 * 序列化时原样写回正文——所以落盘格式仍是标准 `[路径](路径)` / `![](./x.png)`，
 * 只是屏幕上看到的宽度等于胶囊本身，不再被隐藏的路径字符撑开。
 */
export const COMPOSER_CHIP_ATTRIBUTE = 'data-ref-md'

const BLOCK_TAGS = new Set(['BLOCKQUOTE', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'OL', 'P', 'PRE', 'UL'])

/** 胶囊节点由调用方造（图标要跟着 React 渲染的那份 lucide 走），这里只管插拔与序列化。 */
export type ComposerChipBuilder = (token: InlineRefToken) => HTMLElement

/** 序列化正文时的最小单位：一段文字、一枚胶囊、或一个换行。 */
type ComposerUnit = { element: HTMLElement | null; length: number; node: Node | null; text: string }

function isChip(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.hasAttribute(COMPOSER_CHIP_ATTRIBUTE)
}

function chipMarkdown(node: HTMLElement): string {
  return node.getAttribute(COMPOSER_CHIP_ATTRIBUTE) ?? ''
}

function childIndexOf(parent: Node, child: Node): number {
  return Array.prototype.indexOf.call(parent.childNodes, child)
}

function isText(node: Node | null): node is Text {
  return node !== null && node.nodeType === Node.TEXT_NODE
}

/**
 * 深度优先摊平成单位序列。Chrome 在 contenteditable 里会产 `div` 分行、`br` 占空行，
 * 这里统一成「块起点补一个换行 + br 算一个换行」，序列化与下标换算共用同一次遍历，两边才不会打架。
 */
function collectUnits(root: HTMLElement): ComposerUnit[] {
  const units: ComposerUnit[] = []
  const emit = (text: string, node: Node | null, element: HTMLElement | null = null) => {
    if (text.length > 0) units.push({ element, length: text.length, node, text })
  }
  const atLineStart = () => units.length === 0 || units[units.length - 1].text.endsWith('\n')

  const walkInline = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (isText(child)) emit(child.data, child)
      else if (isChip(child)) emit(chipMarkdown(child), child, child)
      else if (child instanceof HTMLBRElement) emit('\n', child)
      else if (child instanceof HTMLElement) walkInline(child)
    }
  }

  const walkBlock = (block: HTMLElement, isRoot: boolean) => {
    if (!isRoot && !atLineStart()) emit('\n', block)
    for (const child of Array.from(block.childNodes)) {
      if (child instanceof HTMLElement && BLOCK_TAGS.has(child.tagName)) {
        walkBlock(child, false)
        continue
      }
      if (isText(child)) emit(child.data, child)
      else if (isChip(child)) emit(chipMarkdown(child), child, child)
      else if (child instanceof HTMLBRElement) emit('\n', child)
      else if (child instanceof HTMLElement) walkInline(child)
    }
  }

  walkBlock(root, true)
  return units
}

/** 正文 DOM → 落盘用的 Markdown 文本。 */
export function serializeComposer(root: HTMLElement): string {
  let out = ''
  for (const unit of collectUnits(root)) out += unit.text
  return out
}

/** 某个正文下标对应的 DOM 位置（选区用）；越界退到末尾。 */
function positionAtOffset(root: HTMLElement, index: number): { node: Node; offset: number } | null {
  const target = Math.max(index, 0)
  let consumed = 0
  for (const unit of collectUnits(root)) {
    const next = consumed + unit.length
    if (target <= next) {
      const inside = target - consumed
      if (isText(unit.node)) return { node: unit.node, offset: Math.min(inside, unit.node.data.length) }
      const anchor = unit.element ?? unit.node
      if (!anchor?.parentNode) return null
      const at = childIndexOf(anchor.parentNode, anchor)
      return { node: anchor.parentNode, offset: inside === 0 ? at : at + 1 }
    }
    consumed = next
  }
  return { node: root, offset: root.childNodes.length }
}

/** 某个正文下标对应的插入点（改 DOM 用）；落在文字中间就劈开这段文字。 */
function insertionAtOffset(root: HTMLElement, index: number): { parent: HTMLElement; ref: Node | null } | null {
  const position = positionAtOffset(root, index)
  if (!position) return null
  if (isText(position.node)) {
    const parent = position.node.parentElement
    if (!parent) return null
    if (position.offset === 0) return { parent, ref: position.node }
    if (position.offset >= position.node.data.length) return { parent, ref: position.node.nextSibling }
    return { parent, ref: position.node.splitText(position.offset) }
  }
  const parent = position.node instanceof HTMLElement ? position.node : position.node.parentElement
  if (!parent) return null
  return { parent, ref: parent.childNodes[position.offset] ?? null }
}

/** DOM 位置 → 正文下标（和 positionAtOffset 走同一次摊平）。 */
function offsetOfPosition(root: HTMLElement, node: Node, offset: number): number {
  let consumed = 0
  for (const unit of collectUnits(root)) {
    if (isText(unit.node) && unit.node === node) return consumed + Math.min(offset, unit.length)
    if (unit.node === node && !isText(unit.node) && offset === 0) return consumed
    const container = unit.element ?? unit.node
    if (container && container.parentNode === node) {
      const at = childIndexOf(node, container)
      if (offset === at) return consumed
      if (offset === at + 1) return consumed + unit.length
    }
    consumed += unit.length
  }
  return consumed
}

/** 当前选区起点在正文里的下标；焦点不在输入框内返回 null。 */
export function composerCaretOffset(root: HTMLElement): number | null {
  const selection = window.getSelection?.()
  if (!selection || selection.rangeCount === 0) return null
  let node: Node | null = selection.anchorNode
  let offset = selection.anchorOffset
  if (!node || !root.contains(node)) return null
  // 选区锚点落在胶囊内部（拖选跨过它）：按胶囊右沿算。
  if (!isText(node)) {
    const chip = (node as Element).closest(`[${COMPOSER_CHIP_ATTRIBUTE}]`)
    if (chip?.parentNode && root.contains(chip)) {
      node = chip.parentNode
      offset = childIndexOf(node, chip) + 1
    }
  }
  return offsetOfPosition(root, node, offset)
}

/** 第 index 枚胶囊在正文里占的区间（拖拽起手时指示线画在它原位置，落点判断也要用）。 */
export function composerChipRange(root: HTMLElement, index: number): { end: number; start: number } | null {
  const chip = composerChipElements(root)[index]
  if (!chip) return null
  let consumed = 0
  for (const unit of collectUnits(root)) {
    if (unit.element === chip) return { start: consumed, end: consumed + unit.length }
    consumed += unit.length
  }
  return null
}

function rangeOfChipElement(root: HTMLElement, chip: HTMLElement): { end: number; start: number } | null {
  return composerChipRange(root, composerChipElements(root).indexOf(chip))
}

/**
 * 屏幕坐标落在正文哪个字符上（拖入/拖拽落点用）。
 * 指针经常滑到正文够不着的空白处（上下留白、行尾之后），先把坐标夹回输入框内再量，落点才一直跟得住。
 * 命中的是胶囊时，胶囊内部没有光标可停，按左右半边吸到它的外沿。
 */
export function composerOffsetFromPoint(root: HTMLElement, clientX: number, clientY: number): number | null {
  const box = root.getBoundingClientRect()
  const x = Math.min(Math.max(clientX, box.left + 1), box.right - 1)
  const y = Math.min(Math.max(clientY, box.top + 1), box.bottom - 1)
  const caret = document.caretPositionFromPoint?.(x, y) ?? null
  const fromPoint = caret ? { node: caret.offsetNode, offset: caret.offset } : caretRangeFromPoint(x, y)
  if (!fromPoint || !root.contains(fromPoint.node)) return null
  const anchor = isText(fromPoint.node) ? fromPoint.node.parentElement : fromPoint.node
  const chip = anchor instanceof Element ? anchor.closest(`[${COMPOSER_CHIP_ATTRIBUTE}]`) : null
  if (chip instanceof HTMLElement && root.contains(chip)) {
    const range = rangeOfChipElement(root, chip)
    if (range) {
      const chipBox = chip.getBoundingClientRect()
      return x >= chipBox.left + chipBox.width / 2 ? range.end : range.start
    }
  }
  return offsetOfPosition(root, fromPoint.node, fromPoint.offset)
}

type CaretRange = { node: Node; offset: number } | null

function caretRangeFromPoint(clientX: number, clientY: number): CaretRange {
  const legacy = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  const range = legacy.caretRangeFromPoint?.(clientX, clientY)
  return range?.startContainer ? { node: range.startContainer, offset: range.startOffset } : null
}

/** 把光标放到某个正文下标。 */
export function setComposerCaret(root: HTMLElement, index: number): void {
  const position = positionAtOffset(root, index)
  if (!position) return
  const selection = window.getSelection?.()
  if (!selection) return
  const range = document.createRange()
  range.setStart(position.node, position.offset)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * 某个单位在其内部偏移处的光标盒：文字量左边那个字符（落在行首就量右边那个），
 * 胶囊取自己的左/右沿；换行符这类没有自己盒子的返回 null。
 */
function caretBoxInUnit(unit: ComposerUnit | undefined, inside: number): { height: number; left: number; top: number } | null {
  if (!unit) return null
  const node = unit.node
  if (isText(node)) {
    const data = node.data
    if (data.length === 0) return null
    const after = inside > 0
    const from = after ? Math.min(inside, data.length) - 1 : 0
    const to = after ? Math.min(inside, data.length) : Math.min(1, data.length)
    const range = document.createRange()
    range.setStart(node, from)
    range.setEnd(node, to)
    // 折行时同一段文字会给多个片段，取光标那一侧的最后/最先一段才落在正确的行上。
    const rects = range.getClientRects()
    const rect = after ? rects[rects.length - 1] : rects[0]
    if (!rect || rect.height === 0) return null
    return { height: rect.height, left: after ? rect.right : rect.left, top: rect.top }
  }
  // 换行符（br 占空行、块起点补的那一个）没有自己的盒子，或盒子宽到整行，交给左右邻居借位。
  if (unit.text === '\n') return null
  const element = unit.element ?? unit.node
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return null
  const rect = (element as Element).getBoundingClientRect()
  if (rect.height === 0) return null
  return { height: rect.height, left: inside <= 0 ? rect.left : rect.right, top: rect.top }
}

/** 下标处的光标盒；正好落在换行、空行这类量不到的位置，就按落在 breaks 哪一侧向左右邻居借。 */
function caretBoxNear(units: ComposerUnit[], index: number): { height: number; left: number; top: number } | null {
  const target = Math.max(index, 0)
  let consumed = 0
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]
    const next = consumed + unit.length
    if (target <= next) {
      const inside = target - consumed
      const before = caretBoxInUnit(units[i - 1], units[i - 1]?.length ?? 0)
      const after = caretBoxInUnit(units[i + 1], 0)
      return caretBoxInUnit(unit, inside) ?? (inside > 0 ? (after ?? before) : (before ?? after))
    }
    consumed = next
  }
  const last = units[units.length - 1]
  return last ? caretBoxInUnit(last, last.length) : null
}

/** 插入指示线的位置（拖拽时画一条竖线，坐标相对 field 容器）。 */
export function composerCaretRect(root: HTMLElement, index: number, host: HTMLElement): { height: number; left: number; top: number } | null {
  const box = caretBoxNear(collectUnits(root), index)
  if (!box) return null
  const hostRect = host.getBoundingClientRect()
  return { height: box.height, left: box.left - hostRect.left, top: box.top - hostRect.top }
}

/** 按正文顺序把色号写回每枚胶囊，图例与正文胶囊才不会各染各的。 */
export function syncComposerChipColors(root: HTMLElement): void {
  const chips = composerChipElements(root)
  const colors = inlineRefColorKeys(parseInlineRefs(serializeComposer(root)))
  chips.forEach((chip, index) => {
    const colorKey = colors[index] ?? 'slate'
    chip.setAttribute('data-ref-color', colorKey)
  })
}

/** 正文里的胶囊节点，按出现顺序。 */
export function composerChipElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[${COMPOSER_CHIP_ATTRIBUTE}]`))
}

/** 在指定下标插一枚胶囊，返回插入后的光标下标。 */
export function insertComposerChip(root: HTMLElement, at: number, md: string, build: ComposerChipBuilder): number {
  const insertion = insertionAtOffset(root, at)
  if (!insertion) return at
  const [token] = parseInlineRefs(md)
  insertion.parent.insertBefore(token ? build(token) : document.createTextNode(md), insertion.ref)
  syncComposerChipColors(root)
  return at + md.length
}

/** 在指定下标插一段纯文字（多枚引用之间的空格）。 */
export function insertComposerText(root: HTMLElement, at: number, text: string): number {
  const insertion = insertionAtOffset(root, at)
  if (!insertion) return at
  insertion.parent.insertBefore(document.createTextNode(text), insertion.ref)
  return at + text.length
}

/** 删掉第 index 枚胶囊（图例行 ✕ 用的就是正文里的出现顺序）。 */
export function removeComposerChip(root: HTMLElement, index: number): boolean {
  const chip = composerChipElements(root)[index]
  if (!chip) return false
  chip.remove()
  syncComposerChipColors(root)
  return true
}

/** 把第 index 枚胶囊搬到 toIndex（搬运前的正文坐标系）；落在自己身上视为没动。 */
export function moveComposerChip(root: HTMLElement, index: number, toIndex: number): boolean {
  const chip = composerChipElements(root)[index]
  if (!chip) return false
  const insertion = insertionAtOffset(root, toIndex)
  if (!insertion) return false
  const ref = insertion.ref === chip ? chip.nextSibling : insertion.ref
  if (insertion.parent === chip) return false
  if (ref === chip.nextSibling && insertion.parent === chip.parentNode) return false
  chip.remove()
  insertion.parent.insertBefore(chip, ref)
  syncComposerChipColors(root)
  return true
}

/** 用落盘正文重建输入框内容（草稿恢复、发送后清空）。 */
export function setComposerMarkdown(root: HTMLElement, text: string, build: ComposerChipBuilder): void {
  const fragment = document.createDocumentFragment()
  let cursor = 0
  for (const token of parseInlineRefs(text)) {
    if (token.start > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, token.start)))
    fragment.appendChild(build(token))
    cursor = token.end
  }
  if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)))
  root.replaceChildren(fragment)
  syncComposerChipColors(root)
}

export function clearComposer(root: HTMLElement): void {
  root.replaceChildren()
}
