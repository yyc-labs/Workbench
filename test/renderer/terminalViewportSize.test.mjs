import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { TERMINAL_FONT_METRICS, TERMINAL_LIST_WIDTH, TERMINAL_PANEL_HEADER_HEIGHT, TERMINAL_SCROLLBAR_WIDTH, computeTerminalPanelViewport, resolveTerminalListWidth } = loadTsModule('src/core/renderer/lib/terminalViewportSize.ts')
const { MONO_FONT_STACK, TERMINAL_FONT_STACK } = loadTsModule('src/core/renderer/lib/fonts.ts')

// 与 Consolas 13px / lineHeight 1 对应的典型单元格尺寸（与源码兜底常量同值）
const CELL = { width: 7.15, height: 15 }

test('字体规格与面板常量保持度量基准', () => {
  assert.equal(TERMINAL_FONT_METRICS.fontSize, 13)
  assert.equal(TERMINAL_FONT_METRICS.lineHeight, 1, '行高倍率 1：行块紧贴，ASCII art 不被拉散')
  assert.equal(TERMINAL_LIST_WIDTH, 208)
  assert.equal(TERMINAL_PANEL_HEADER_HEIGHT, 36)
  assert.equal(TERMINAL_SCROLLBAR_WIDTH, 14)
})

test('终端字体栈独立于全局栈且首选保持 Consolas（零度量漂移）', () => {
  assert.equal(TERMINAL_FONT_METRICS.fontFamily, TERMINAL_FONT_STACK)
  assert.notEqual(TERMINAL_FONT_STACK, MONO_FONT_STACK, '终端栈必须独立于全局 --font-mono')
  assert.ok(TERMINAL_FONT_STACK.startsWith('Consolas'), '首选字体变更会使 measureText(W) 与 CELL 漂移')
  assert.ok(TERMINAL_FONT_STACK.includes("'Microsoft YaHei'"), 'CJK 回退修复框线混排宽度错配')
  assert.equal(MONO_FONT_STACK, "Consolas, 'Courier New', monospace", '全局栈不得被改动')
})

test('bottom dock：宽取视口宽、高取 ratio 视口高，扣边框/列表/header/滚动条', () => {
  const { cols, rows } = computeTerminalPanelViewport({
    dock: 'bottom',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    cellSize: CELL,
  })
  // areaWidth = 1477 - 2 - 208 = 1267 → floor((1267-14)/7.15) = 175
  // areaHeight = trunc(873*0.35) - 2 - 36 = 267 → floor(267/15) = 17
  assert.deepEqual({ cols, rows }, { cols: 175, rows: 17 })
})

test('自定义列表宽度参与视口预测（拖宽列表 = 少列）', () => {
  const wideList = computeTerminalPanelViewport({
    dock: 'bottom',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    listWidth: 360,
    cellSize: CELL,
  })
  const narrowList = computeTerminalPanelViewport({
    dock: 'bottom',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    listWidth: 160,
    cellSize: CELL,
  })
  // 360 → areaWidth 1115 → floor((1115-14)/7.15) = 153
  assert.deepEqual(wideList, { cols: 153, rows: 17 })
  // 160 → areaWidth 1315 → floor((1315-14)/7.15) = 181
  assert.deepEqual(narrowList, { cols: 181, rows: 17 })
})

test('列表宽度收敛：clamp [160, 360]，窄面板至少给终端区留 240px', () => {
  assert.equal(resolveTerminalListWidth(undefined, 1477), 208)
  assert.equal(resolveTerminalListWidth(100, 1477), 160)
  assert.equal(resolveTerminalListWidth(999, 1477), 360)
  // 侧停靠面板仅 200px：上限 160，保证不把终端区挤成负宽。
  assert.equal(resolveTerminalListWidth(360, 200), 160)
  assert.equal(resolveTerminalListWidth(260, 500), 260)
})

test('列表折叠时终端区占满宽度；字号变化按比例影响单元格尺寸', () => {
  const expanded = computeTerminalPanelViewport({
    dock: 'bottom',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    cellSize: CELL,
  })
  const collapsed = computeTerminalPanelViewport({
    dock: 'bottom',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    listCollapsed: true,
    cellSize: CELL,
  })
  // 折叠：areaWidth = 1477 - 2 = 1475 → floor((1475-14)/7.15) = 204
  assert.deepEqual(collapsed, { cols: 204, rows: 17 })
  assert.ok(collapsed.cols > expanded.cols)

  // 字号 26 = 13 的两倍：兜底单元格尺寸也翻倍
  const bigger = computeTerminalPanelViewport({
    dock: 'bottom',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    fontSize: 26,
  })
  assert.equal(bigger.cols, Math.floor((1267 - 14) / (7.15 * 2)))
  assert.equal(bigger.rows, Math.floor(267 / (15 * 2)))
})

test('侧停靠窄面板的视口按收敛后的列表宽度计算', () => {
  const { cols } = computeTerminalPanelViewport({
    dock: 'left',
    sizeRatio: 0.2,
    windowWidth: 1000,
    windowHeight: 800,
    listWidth: 360,
    cellSize: CELL,
  })
  // panelWidth 200 → 列表收敛到 160 → areaWidth 38 → floor((38-14)/7.15) = 3
  assert.equal(cols, 3)
})

test('left dock：宽取 ratio 视口宽（小数截断）、高取视口高', () => {
  const { cols, rows } = computeTerminalPanelViewport({
    dock: 'left',
    sizeRatio: 0.35,
    windowWidth: 1477,
    windowHeight: 873,
    cellSize: CELL,
  })
  // areaWidth = trunc(516.95) - 2 - 208 = 306 → floor((306-14)/7.15) = 40
  // areaHeight = 873 - 2 - 36 = 835 → floor(835/15) = 55
  assert.deepEqual({ cols, rows }, { cols: 40, rows: 55 })
})

test('top / right dock 与 bottom / left 对称', () => {
  const top = computeTerminalPanelViewport({ dock: 'top', sizeRatio: 0.5, windowWidth: 1200, windowHeight: 800, cellSize: CELL })
  const bottom = computeTerminalPanelViewport({ dock: 'bottom', sizeRatio: 0.5, windowWidth: 1200, windowHeight: 800, cellSize: CELL })
  assert.deepEqual(top, bottom)
  const left = computeTerminalPanelViewport({ dock: 'left', sizeRatio: 0.5, windowWidth: 1200, windowHeight: 800, cellSize: CELL })
  const right = computeTerminalPanelViewport({ dock: 'right', sizeRatio: 0.5, windowWidth: 1200, windowHeight: 800, cellSize: CELL })
  assert.deepEqual(left, right)
})

test('极端尺寸按 FitAddon 语义钳制最小值', () => {
  const { cols, rows } = computeTerminalPanelViewport({
    dock: 'left',
    sizeRatio: 0.2,
    windowWidth: 300,
    windowHeight: 200,
    cellSize: CELL,
  })
  // areaWidth = 60 - 2 - 208 < 0 → cols 钳到 2；areaHeight = 162 → floor(162/15) = 10
  assert.equal(cols, 2)
  assert.equal(rows, 10)
})

test('predictCurrentPanelViewport 按面板几何与窗口尺寸取视口', () => {
  const { predictCurrentPanelViewport } = loadTsModule('src/core/renderer/lib/terminalViewportSize.ts')
  const previousWindow = globalThis.window
  // 度量在无 document 的环境走兜底常量 { width: 7.15, height: 15 }（与 CELL 同值）
  globalThis.window = { innerWidth: 1477, innerHeight: 873, devicePixelRatio: 1 }
  try {
    const viewport = predictCurrentPanelViewport({ dock: 'bottom', sizeRatio: 0.35 })
    const direct = computeTerminalPanelViewport({ dock: 'bottom', sizeRatio: 0.35, windowWidth: 1477, windowHeight: 873, cellSize: CELL })
    assert.deepEqual(viewport, direct)
    // dock 变化应反映到结果（left dock 宽按 ratio 视口宽）
    const left = predictCurrentPanelViewport({ dock: 'left', sizeRatio: 0.35 })
    assert.notDeepEqual(left, viewport)
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = previousWindow
    }
  }
})
