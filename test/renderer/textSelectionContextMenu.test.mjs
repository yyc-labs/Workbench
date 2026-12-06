import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { describeTextSelectionTarget, isPointInsideSelectionRects, isRightGestureDrag, normalizeSelectionText, readDocumentTextSelection, releaseSelectionFocus, resolveTextSelectionMenuText, shouldSkipTextSelectionTarget } = loadTsModule('src/core/renderer/lib/textSelectionContextMenu.ts')

/** 只实现判定用到的成员，避免单测引入 DOM 环境。 */
function fakeElement({ tagName = 'DIV', editable = false, excluded = false, inCard = false }) {
  return {
    tagName,
    isContentEditable: editable,
    closest: (selector) => {
      if (excluded && (selector.includes('.monaco-editor') || selector.includes('data-text-context-menu'))) return { selector }
      if (inCard && selector.includes('data-text-selection-context-menu')) return { selector }
      return null
    },
  }
}

function rect(left, top, width = 60, height = 18) {
  return { left, top, right: left + width, bottom: top + height }
}

test('表单控件、富文本区、编辑器容器都不接管页面文字卡片', () => {
  const input = describeTextSelectionTarget(fakeElement({ tagName: 'INPUT' }))
  assert.equal(input.isFormControl, true)
  assert.equal(shouldSkipTextSelectionTarget(input), true)

  const editable = describeTextSelectionTarget(fakeElement({ tagName: 'P', editable: true }))
  assert.equal(editable.isEditable, true)
  assert.equal(shouldSkipTextSelectionTarget(editable), true)

  const monaco = describeTextSelectionTarget(fakeElement({ excluded: true }))
  assert.equal(monaco.insideExcludedSurface, true)
  assert.equal(shouldSkipTextSelectionTarget(monaco), true)

  const plain = describeTextSelectionTarget(fakeElement({}))
  assert.deepEqual(plain, { isFormControl: false, isEditable: false, insideExcludedSurface: false, insideMenuCard: false })
  assert.equal(shouldSkipTextSelectionTarget(plain), false)
})

test('点已经弹出的文本卡片上不再叠一张卡', () => {
  const inCard = describeTextSelectionTarget(fakeElement({ inCard: true }))
  assert.equal(inCard.insideMenuCard, true)
  assert.equal(shouldSkipTextSelectionTarget(inCard), true)
})

test('describeTextSelectionTarget 读不到元素时返回 null', () => {
  assert.equal(describeTextSelectionTarget(null), null)
})

test('normalizeSelectionText 去掉首尾空白并把不换行空格还原成普通空格', () => {
  assert.equal(normalizeSelectionText('  hello  '), 'hello')
  assert.equal(normalizeSelectionText('\n\n第一段\n第二段\n\n'), '第一段\n第二段')
  assert.equal(normalizeSelectionText('a\u00a0b'), 'a b')
  // 纯空白选区等于没选中。
  assert.equal(normalizeSelectionText(' \n\t '), '')
})

test('isRightGestureDrag 用按下点到菜单点的位移区分右键手势与右键点击', () => {
  // 没记到按下起点（如键盘唤起）：不算手势。
  assert.equal(isRightGestureDrag(null, { x: 100, y: 100 }), false)
  // 手抖几个像素仍然是一次右键点击。
  assert.equal(isRightGestureDrag({ x: 100, y: 100 }, { x: 103, y: 102 }), false)
  // 拉过一段距离才当手势：手势为主，卡片让位。
  assert.equal(isRightGestureDrag({ x: 100, y: 100 }, { x: 100, y: 140 }), true)
  assert.equal(isRightGestureDrag({ x: 100, y: 100 }, { x: 40, y: 100 }), true)
  assert.equal(isRightGestureDrag({ x: 100, y: 100 }, { x: 100, y: 120 }, 40), false)
})

test('isPointInsideSelectionRects 命中任意一行即可，跨行选区也能命中', () => {
  const rects = [rect(100, 100), rect(40, 120)]
  assert.equal(isPointInsideSelectionRects(rects, { x: 120, y: 108 }), true)
  // 第二行（换行后的行框左移）同样命中。
  assert.equal(isPointInsideSelectionRects(rects, { x: 50, y: 125 }), true)
  // 行间空隙与选区外都不算命中。
  assert.equal(isPointInsideSelectionRects(rects, { x: 120, y: 200 }), false)
  assert.equal(isPointInsideSelectionRects([], { x: 120, y: 108 }), false)
})

test('isPointInsideSelectionRects 留几像素容差，行高取整擦边也算命中', () => {
  const rects = [rect(100, 100)]
  assert.equal(isPointInsideSelectionRects(rects, { x: 100, y: 98 }), true)
  assert.equal(isPointInsideSelectionRects(rects, { x: 100, y: 60 }), false)
  assert.equal(isPointInsideSelectionRects(rects, { x: 100, y: 98 }, 0), false)
})

test('resolveTextSelectionMenuText 只在选中正文且右键落在选区上时返回文本', () => {
  const snapshot = { text: '  选中的文字  ', rects: [rect(100, 100)] }
  assert.equal(resolveTextSelectionMenuText(snapshot, { x: 110, y: 110 }), '选中的文字')
  // 右键跑到选区外面：不能弹「复制上次选区」的卡片。
  assert.equal(resolveTextSelectionMenuText(snapshot, { x: 400, y: 400 }), null)
  // 只有空白字符的选区不算选中。
  assert.equal(resolveTextSelectionMenuText({ text: '   ', rects: [rect(100, 100)] }, { x: 110, y: 110 }), null)
})

test('readDocumentTextSelection 过滤空行框，折叠或无行框时返回 null', () => {
  // 真实 Range.getClientRects() 给的是带 width/height 的 DOMRect，这里照同样形状造假。
  const domRect = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height })
  const range = {
    getClientRects: () => [domRect(10, 10, 60, 18), domRect(10, 30, 0, 0)],
  }
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => 'hello' }
  // 零尺寸行框（只选中了换行）没有可点面积，直接丢弃。
  assert.deepEqual(readDocumentTextSelection(selection), { text: 'hello', rects: [rect(10, 10)] })

  assert.equal(readDocumentTextSelection(null), null)
  assert.equal(readDocumentTextSelection({ isCollapsed: true, rangeCount: 1, getRangeAt: () => range, toString: () => '' }), null)
  assert.equal(readDocumentTextSelection({ isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ getClientRects: () => [domRect(1, 1, 0, 0)] }), toString: () => '' }), null)
})

test('releaseSelectionFocus 复制完清掉选区并收起聚焦态', () => {
  let cleared = 0
  const selection = {
    removeAllRanges: () => {
      cleared += 1
    },
  }
  let blurred = 0
  const pageNode = { blur: () => (blurred += 1), closest: () => null }

  releaseSelectionFocus(selection, pageNode)
  assert.equal(cleared, 1)
  assert.equal(blurred, 1)
})

test('releaseSelectionFocus 不动表单控件与富文本编辑器的聚焦', () => {
  let blurred = 0
  const blur = () => (blurred += 1)
  const input = { blur, closest: (selector) => (selector.includes('input') ? { selector } : null) }
  const editor = { blur, closest: (selector) => (selector.includes('contenteditable') ? { selector } : null) }

  releaseSelectionFocus({ removeAllRanges: () => undefined }, input)
  releaseSelectionFocus({ removeAllRanges: () => undefined }, editor)
  assert.equal(blurred, 0)
})

test('releaseSelectionFocus 选区只读或元素不支持 blur 时不抛错', () => {
  const selection = {
    removeAllRanges: () => {
      throw new Error('readonly selection')
    },
  }
  assert.doesNotThrow(() => releaseSelectionFocus(selection, null))
  // 没有 blur 能力的节点（如 document.body 的子节点包装）直接跳过。
  assert.doesNotThrow(() => releaseSelectionFocus(selection, { closest: () => null }))
})
