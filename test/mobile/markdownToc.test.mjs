import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { findActiveHeadingIndex, isVerticalTocGesture, resolveTocSide, resolveTocVelocity, shouldClaimTocGesture, shouldSettleClosed, shouldSettleOpen, TOC_CLOSE_RATIO, TOC_OPEN_RATIO, tocDragProgress, tocDrawerWidth, tocEdgeWidth, tocIndentLevel } = loadTsModule('mobile/src/lib/markdownToc.ts')

test('边缘触发区随屏宽浮动，并夹在 18..28 之间', () => {
  assert.equal(tocEdgeWidth(320), 19)
  assert.equal(tocEdgeWidth(390), 23)
  assert.equal(tocEdgeWidth(200), 18)
  assert.equal(tocEdgeWidth(1000), 28)
  // 拿不到真实屏宽时给一个保守值，不能算出 NaN。
  assert.equal(tocEdgeWidth(0), 18)
  assert.equal(tocEdgeWidth(Number.NaN), 18)
})

test('抽屉宽度占屏宽 78%，大屏封顶 420', () => {
  assert.equal(tocDrawerWidth(390), 304)
  assert.equal(tocDrawerWidth(1000), 420)
  assert.equal(tocDrawerWidth(Number.NaN), 320)
})

test('只有起点落在左右边缘区才算触发，中间不触发', () => {
  assert.equal(resolveTocSide(0, 390), 'left')
  assert.equal(resolveTocSide(tocEdgeWidth(390), 390), 'left')
  assert.equal(resolveTocSide(390, 390), 'right')
  assert.equal(resolveTocSide(390 - tocEdgeWidth(390), 390), 'right')
  assert.equal(resolveTocSide(195, 390), null)
  assert.equal(resolveTocSide(Number.NaN, 390), null)
})

test('朝内拖够距离且明显是横向手势才接管', () => {
  assert.equal(shouldClaimTocGesture(10, 0), true)
  assert.equal(shouldClaimTocGesture(9.9, 0), false)
  // 斜着往下拖：纵向分量太大，不抢。
  assert.equal(shouldClaimTocGesture(12, 10), false)
  assert.equal(shouldClaimTocGesture(12, 4), true)
  // 往回拖不接管。
  assert.equal(shouldClaimTocGesture(-40, 0), false)
  assert.equal(shouldClaimTocGesture(Number.NaN, 0), false)
})

test('纵向占优的手势直接放弃，交给正文滚动', () => {
  assert.equal(isVerticalTocGesture(2, 12), true)
  assert.equal(isVerticalTocGesture(12, 2), false)
  // 还没到 slop 时不下结论。
  assert.equal(isVerticalTocGesture(1, 4), false)
})

test('跟手进度落在 0..1，拖满一个抽屉宽度即满格', () => {
  assert.equal(tocDragProgress(0, 300), 0)
  assert.equal(tocDragProgress(150, 300), 0.5)
  assert.equal(tocDragProgress(300, 300), 1)
  assert.equal(tocDragProgress(900, 300), 1)
  assert.equal(tocDragProgress(-30, 300), 0)
  assert.equal(tocDragProgress(30, 0), 0)
  assert.equal(tocDragProgress(Number.NaN, 300), 0)
})

test('速度只看最近 100ms，样本不够返回 0', () => {
  assert.equal(resolveTocVelocity([]), 0)
  assert.equal(resolveTocVelocity([{ time: 100, inward: 0 }]), 0)
  // 100ms 走 60px = 0.6 px/ms。
  assert.equal(
    resolveTocVelocity([
      { time: 0, inward: 0 },
      { time: 100, inward: 60 },
    ]),
    0.6,
  )
  // 更早的样本被窗口丢掉，只算最近一段：60ms 走 54px。
  assert.equal(
    resolveTocVelocity([
      { time: 0, inward: 0 },
      { time: 60, inward: 6 },
      { time: 120, inward: 60 },
    ]),
    0.9,
  )
  assert.equal(
    resolveTocVelocity([
      { time: 100, inward: 10 },
      { time: 100, inward: 10 },
    ]),
    0,
  )
})

test('滑出松手：过半展开，否则回弹；甩动按方向决定', () => {
  assert.equal(shouldSettleOpen(TOC_OPEN_RATIO, 0), true)
  assert.equal(shouldSettleOpen(TOC_OPEN_RATIO - 0.01, 0), false)
  assert.equal(shouldSettleOpen(0.1, 0.6), true)
  assert.equal(shouldSettleOpen(0.9, -0.6), false)
  assert.equal(shouldSettleOpen(Number.NaN, 0), false)
})

test('拖回松手：比展开阈值宽松，甩出去才立刻关', () => {
  assert.equal(shouldSettleClosed(TOC_CLOSE_RATIO, 0), true)
  assert.equal(shouldSettleClosed(TOC_CLOSE_RATIO + 0.01, 0), false)
  assert.equal(shouldSettleClosed(0.95, -0.6), true)
  assert.equal(shouldSettleClosed(0.2, 0.6), false)
})

test('缩进以文档里最浅的标题为基准，最深压到两级', () => {
  assert.equal(tocIndentLevel(2, 2), 0)
  assert.equal(tocIndentLevel(3, 2), 1)
  assert.equal(tocIndentLevel(4, 2), 2)
  assert.equal(tocIndentLevel(6, 2), 2)
  assert.equal(tocIndentLevel(1, 2), 0)
  assert.equal(tocIndentLevel(Number.NaN, 2), 0)
})

test('当前章节取最后一个起始行不晚于当前行的标题', () => {
  const headings = [{ lineNumber: 1 }, { lineNumber: 10 }, { lineNumber: 30 }, { lineNumber: 50 }]
  assert.equal(findActiveHeadingIndex(headings, 1), 0)
  assert.equal(findActiveHeadingIndex(headings, 9), 0)
  assert.equal(findActiveHeadingIndex(headings, 10), 1)
  assert.equal(findActiveHeadingIndex(headings, 49), 2)
  assert.equal(findActiveHeadingIndex(headings, 500), 3)
  // 还没读到第一个标题。
  assert.equal(findActiveHeadingIndex(headings, 0), -1)
  assert.equal(findActiveHeadingIndex([], 10), -1)
  assert.equal(findActiveHeadingIndex(headings, Number.NaN), -1)
})
