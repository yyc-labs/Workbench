import { TERMINAL_FONT_STACK } from './fonts'
import { normalizeTerminalFontSize, readTerminalFontSize, TERMINAL_FONT_SIZE_DEFAULT } from './terminalPreferences'

/**
 * 终端视口尺寸预测：在没有任何 Terminal 视图挂载时（面板隐藏、项目卡启动 dev server 等），
 * 也能算出集合面板终端区域将要 fit 出的 cols/rows。
 *
 * 为什么需要：pty 以硬编码 80x24 启动，等视图挂载才 resize。若 shell 已在这段窗口内
 * 渲染了 prompt（长 CJK 路径会换行），随后 conpty 的 reflow 会污染屏幕并让
 * PSReadLine 的输入回显错位（输入位置错误）。以面板实际尺寸启动 pty 可消除该窗口。
 *
 * 尺寸公式与 xterm 侧保持同源：
 * - 单元格度量复刻 CharSizeService(TextMetricsMeasureStrategy) 的 measureText('W')；
 * - 几何复刻 FitAddon.proposeDimensions（扣滚动条后按单元格向下取整）。
 * 任一处公式漂移都会造成 spawn 尺寸与 fit 尺寸差 1 列，重新引入上述问题，
 * 因此面板侧常量（header 高度 / 列表宽度）也由此文件单一提供。
 */

/**
 * 终端字体规格：Terminal.tsx 的 XTerm 选项与此保持单一事实源。
 * fontFamily 用终端专用栈（首选仍为 Consolas，保证 measureText('W') 度量不漂移）；
 * 若更换首选字体，必须同步 TERMINAL_CELL_SIZE_FALLBACK(:51) 与
 * test/renderer/terminalViewportSize.test.mjs 的 CELL 常量，否则 spawn 尺寸预测会差列。
 */
export const TERMINAL_FONT_METRICS = {
  fontFamily: TERMINAL_FONT_STACK,
  fontSize: TERMINAL_FONT_SIZE_DEFAULT,
  // 行高压到 1（xterm 下限）：>1 会把每个字符单元格纵向撑高，行块之间出现空隙，
  // 用 █/─ 画的 ASCII art 会被拉散、框线不再连贯。Orca 默认同样是 1。
  // xterm 的 lineHeight 是倍率而非固定值，1 表示行高等于字体高度、行与行紧贴。
  lineHeight: 1,
  letterSpacing: 0.2,
} as const

/** 面板 header 行高度：由 TerminalCollectionPanel 的 header 行消费（原 h-9，rem=16px）。 */
export const TERMINAL_PANEL_HEADER_HEIGHT = 36
/** 面板右侧终端列表宽度（含其 1px border-l，border-box）。 */
export const TERMINAL_LIST_WIDTH = 208
/** 列表宽度用户可拖拽范围。 */
export const TERMINAL_LIST_MIN_WIDTH = 160
export const TERMINAL_LIST_MAX_WIDTH = 360
/** 面板再窄也要给终端区留的最小宽度。 */
const TERMINAL_MIN_CONTENT_WIDTH = 240
/** 面板 1px 边框（四边）。 */
export const TERMINAL_PANEL_BORDER = 1
/** FitAddon 在 scrollback≠0 时扣除的滚动条宽度（xterm ViewportConstants.DEFAULT_SCROLL_BAR_WIDTH）。 */
export const TERMINAL_SCROLLBAR_WIDTH = 14

/**
 * 列表实际渲染宽度：按用户值 clamp [160, 360]，再按面板宽度收敛（至少给终端区留 240px）。
 * 侧停靠窄面板时返回小于用户值的结果；用户拖拽得到的原始值仍保留在配置里，宽面板时恢复。
 */
export function resolveTerminalListWidth(listWidth: number | undefined, panelWidth: number): number {
  const requested = Math.min(TERMINAL_LIST_MAX_WIDTH, Math.max(TERMINAL_LIST_MIN_WIDTH, listWidth ?? TERMINAL_LIST_WIDTH))
  const panelCap = Math.max(TERMINAL_LIST_MIN_WIDTH, Math.floor(panelWidth - TERMINAL_MIN_CONTENT_WIDTH))
  return Math.min(requested, panelCap)
}

/** canvas 度量不可用时的兜底单元格尺寸（Consolas 13px：0.55em 步进 + 行高倍率 1，约 15px 高）。 */
const TERMINAL_CELL_SIZE_FALLBACK = { width: 7.15, height: 15 }

export interface TerminalCellSize {
  width: number
  height: number
}

export interface TerminalPanelViewportInput {
  dock: 'bottom' | 'top' | 'left' | 'right'
  sizeRatio: number
  windowWidth: number
  windowHeight: number
  /** 右侧列表实际宽度（用户可拖拽调整）；缺省按 TERMINAL_LIST_WIDTH。 */
  listWidth?: number
  /** 终端列表是否折叠（折叠后列表不占宽度）。 */
  listCollapsed?: boolean
  /** 终端字号（Ctrl+滚轮缩放后的持久化值）；缺省读取 localStorage。 */
  fontSize?: number
  /** 测试注入；缺省时走 measureTerminalCellSize()。 */
  cellSize?: TerminalCellSize
}

const cachedCellSizes = new Map<number, TerminalCellSize>()

function fallbackCellSize(fontSize: number): TerminalCellSize {
  const scale = fontSize / TERMINAL_FONT_SIZE_DEFAULT
  return { width: TERMINAL_CELL_SIZE_FALLBACK.width * scale, height: TERMINAL_CELL_SIZE_FALLBACK.height * scale }
}

/**
 * 测量终端单元格 CSS 尺寸，复刻 xterm 的度量链路：
 * CharSizeService 测 'W' 步进与 fontBoundingBox 高度，DomRenderer 再按
 * dpr → device → css 换算（初始 cols=80/rows=24）。结果按字号缓存（字体配置不变时恒定）。
 */
export function measureTerminalCellSize(fontSize: number = readTerminalFontSize()): TerminalCellSize {
  const normalizedFontSize = normalizeTerminalFontSize(fontSize)
  const cached = cachedCellSizes.get(normalizedFontSize)
  if (cached) return cached

  let measured: TerminalCellSize | null = null
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx) {
      ctx.font = `${normalizedFontSize}px ${TERMINAL_FONT_METRICS.fontFamily}`
      const metrics = ctx.measureText('W')
      if (typeof metrics.fontBoundingBoxAscent === 'number' && typeof metrics.fontBoundingBoxDescent === 'number') {
        const charWidth = metrics.width
        const charHeight = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent
        const dpr = window.devicePixelRatio || 1
        measured = {
          width: Math.round(((charWidth * dpr + Math.round(TERMINAL_FONT_METRICS.letterSpacing)) * 80) / dpr) / 80,
          height: Math.round((Math.floor(Math.ceil(charHeight * dpr) * TERMINAL_FONT_METRICS.lineHeight) * 24) / dpr) / 24,
        }
      }
    }
  } catch {
    /* 度量不可用：走兜底常量 */
  }

  if (!measured || !(measured.width > 0) || !(measured.height > 0)) {
    measured = fallbackCellSize(normalizedFontSize)
  }
  cachedCellSizes.set(normalizedFontSize, measured)
  return measured
}

/**
 * 预测集合面板终端区域的 cols/rows（与 Terminal 挂载后 FitAddon.fit() 的结果一致）。
 *
 * 几何推导（均 border-box，见 TerminalCollectionPanel.tsx）：
 * - 面板内容区 = 面板尺寸 - 2×1px 边框；
 * - 终端区宽 = 内容宽 - 208px 列表；终端区高 = 内容高 - 36px header；
 * - 面板宽/高按 dock 由视口或 sizeRatio 决定（CSS vh/vw，可能为小数，
 *   这里按 getComputedStyle→parseInt 的截断语义取整）。
 */
export function computeTerminalPanelViewport(input: TerminalPanelViewportInput): { cols: number; rows: number } {
  const horizontal = input.dock === 'bottom' || input.dock === 'top'
  const panelWidth = horizontal ? input.windowWidth : input.sizeRatio * input.windowWidth
  const panelHeight = horizontal ? input.sizeRatio * input.windowHeight : input.windowHeight

  const listWidth = input.listCollapsed ? 0 : resolveTerminalListWidth(input.listWidth, Math.trunc(panelWidth))
  const areaWidth = Math.trunc(panelWidth) - TERMINAL_PANEL_BORDER * 2 - listWidth
  const areaHeight = Math.trunc(panelHeight) - TERMINAL_PANEL_BORDER * 2 - TERMINAL_PANEL_HEADER_HEIGHT

  const fontSize = input.fontSize ?? readTerminalFontSize()
  const cell = input.cellSize ?? measureTerminalCellSize(fontSize)
  // 与 FitAddon.proposeDimensions 同构：滚动条宽度从可用宽度中扣除，再向下取整
  const cols = Math.max(2, Math.floor((areaWidth - TERMINAL_SCROLLBAR_WIDTH) / cell.width))
  const rows = Math.max(1, Math.floor(areaHeight / cell.height))
  return { cols, rows }
}

/** 集合面板几何的最小结构（appStore.floatingPanel 的只读投影）。 */
export interface TerminalPanelGeometry {
  dock: 'bottom' | 'top' | 'left' | 'right'
  sizeRatio: number
  listWidth?: number
  listCollapsed?: boolean
}

/**
 * 按当前面板几何 + 窗口尺寸取预测视口：各启动入口（项目主运行 / 运行任务）共用，
 * 保证 pty spawn 尺寸与 Terminal 挂载后 FitAddon.fit() 的结果一致。
 */
export function predictCurrentPanelViewport(panel: TerminalPanelGeometry): { cols: number; rows: number } {
  return computeTerminalPanelViewport({
    dock: panel.dock,
    sizeRatio: panel.sizeRatio,
    listWidth: panel.listWidth,
    listCollapsed: panel.listCollapsed,
    windowWidth: window.innerWidth,
    windowHeight: window.innerHeight,
  })
}
