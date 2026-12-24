import type { ProjectFileNode } from '../../../shared/types'

/**
 * Code 页右侧工作区 Rail 的纯数据模型：2D 布局树、尺寸约束、落点判定、路径归类与持久化归一化。
 * 不依赖 React / DOM，供页面 hook 与 Node test 直接复用。
 */

export const CODE_WORKSPACE_MIN_PANEL_SIZE = 100
export const CODE_WORKSPACE_DEFAULT_WIDTH = 320
export const CODE_WORKSPACE_RAIL_VERSION = 1
export const WORKSPACE_DROP_ZONE_RATIO = 0.22

export type WorkspaceSplitDirection = 'horizontal' | 'vertical'
export type WorkspaceDropZone = 'left' | 'right' | 'top' | 'bottom'

export type WorkspaceLayoutNode =
  | { type: 'panel'; id: string }
  | {
      type: 'split'
      id: string
      direction: WorkspaceSplitDirection
      first: WorkspaceLayoutNode
      second: WorkspaceLayoutNode
      ratio: number
    }

export type CodeWorkspacePanel =
  | { id: string; kind: 'file'; relativePath: string }
  | { id: string; kind: 'folder'; relativePaths: string[] }
  /** 只读代码快照面板：内容来自转录引用的快照，不落盘、不可编辑。 */
  | { id: string; kind: 'snapshot'; transcriptId: string; referenceId: string; relativePath: string }
  /** 终端面板：绑定一个托管终端进程（processKey）；null = 未绑定/进程已结束，面板显示选择或新建入口。 */
  | { id: string; kind: 'terminal'; processKey: string | null }

export type CodeWorkspaceRailState = {
  version: typeof CODE_WORKSPACE_RAIL_VERSION
  workspaceWidth: number
  panels: CodeWorkspacePanel[]
  layout: WorkspaceLayoutNode | null
  /** 双击拖拽区折叠后保留面板与宽度，只收起占位；面板清空时自动复位。 */
  collapsed: boolean
}

export type WorkspaceInsertTarget = {
  panelId: string
  zone: WorkspaceDropZone
}

export type DropRectLike = {
  left: number
  top: number
  width: number
  height: number
}

export function createEmptyWorkspaceRailState(): CodeWorkspaceRailState {
  return {
    version: CODE_WORKSPACE_RAIL_VERSION,
    workspaceWidth: CODE_WORKSPACE_DEFAULT_WIDTH,
    panels: [],
    layout: null,
    collapsed: false,
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeDropPath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, '/')
  if (!trimmed) return ''
  const isDirectory = trimmed.endsWith('/')
  const collapsed = trimmed
    .replace(/\/{2,}/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
  if (!collapsed || collapsed === '.') return ''
  if (collapsed.split('/').some((segment) => segment === '..')) return ''
  return isDirectory ? `${collapsed}/` : collapsed
}

/** 规范化拖入/落盘的路径列表：去重保序，目录保留尾斜杠以区分文件。 */
export function normalizeDroppedPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of paths) {
    const normalized = normalizeDropPath(raw)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
  }
  return result
}

/**
 * 把一批路径并入已有面板（拖到面板中间区域时使用）：复用原 panel id，布局树无需改动。
 * 文件面板并入第二条路径后会自动升级为 folder 面板。无新增/未知面板返回原 state 或 null。
 */
export function mergePathsIntoPanel(state: CodeWorkspaceRailState, panelId: string, paths: readonly string[]): CodeWorkspaceRailState | null {
  const panel = state.panels.find((item) => item.id === panelId)
  if (!panel || panel.kind === 'terminal' || panel.kind === 'snapshot') return null
  const existing = panel.kind === 'file' ? [panel.relativePath] : panel.relativePaths
  const merged = normalizeDroppedPaths([...existing, ...paths])
  if (merged.length === existing.length && merged.every((path, index) => path === existing[index])) return state
  const nextPanel = buildPanelFromPaths(merged, panel.id)
  if (!nextPanel) return null
  return { ...state, panels: state.panels.map((item) => (item.id === panelId ? nextPanel : item)) }
}

/** 路径归类：单文件 → file 面板；单目录 / 多选混合 → folder 面板（整批合并）。 */
export function buildPanelFromPaths(paths: readonly string[], id: string): CodeWorkspacePanel | null {
  const normalized = normalizeDroppedPaths(paths)
  if (normalized.length === 0) return null
  if (normalized.length === 1 && !normalized[0].endsWith('/')) {
    return { id, kind: 'file', relativePath: normalized[0] }
  }
  return { id, kind: 'folder', relativePaths: normalized }
}

/** 把最后一个面板替换为指定面板（复用 id 与布局位置，不新增面板）；无面板时返回 null。 */
export function replaceLastPanel(state: CodeWorkspaceRailState, panel: CodeWorkspacePanel): CodeWorkspaceRailState | null {
  const last = state.panels[state.panels.length - 1]
  if (!last) return null
  const nextPanel = { ...panel, id: last.id }
  if (JSON.stringify(last) === JSON.stringify(nextPanel)) return state
  return { ...state, panels: state.panels.map((item) => (item.id === last.id ? nextPanel : item)) }
}

/** 把最后一个面板替换为单文件面板（复用 id 与布局位置，不新增面板）。 */
export function replaceLastPanelWithFile(state: CodeWorkspaceRailState, relativePath: string): CodeWorkspaceRailState | null {
  const last = state.panels[state.panels.length - 1]
  if (!last) return null
  const nextPanel = buildPanelFromPaths([relativePath], last.id)
  if (!nextPanel) return null
  return replaceLastPanel(state, nextPanel)
}

/** 把最后一个面板替换为只读快照面板（转录引用复用）。 */
export function replaceLastPanelWithSnapshot(state: CodeWorkspaceRailState, snapshot: { transcriptId: string; referenceId: string; relativePath: string }): CodeWorkspaceRailState | null {
  const last = state.panels[state.panels.length - 1]
  if (!last) return null
  return replaceLastPanel(state, { id: last.id, kind: 'snapshot', ...snapshot })
}

export function getLayoutMinWidth(node: WorkspaceLayoutNode | null): number {
  if (!node) return 0
  if (node.type === 'panel') return CODE_WORKSPACE_MIN_PANEL_SIZE
  if (node.direction === 'horizontal') {
    return getLayoutMinWidth(node.first) + getLayoutMinWidth(node.second)
  }
  return Math.max(getLayoutMinWidth(node.first), getLayoutMinWidth(node.second))
}

export function getLayoutMinHeight(node: WorkspaceLayoutNode | null): number {
  if (!node) return 0
  if (node.type === 'panel') return CODE_WORKSPACE_MIN_PANEL_SIZE
  if (node.direction === 'horizontal') {
    return Math.max(getLayoutMinHeight(node.first), getLayoutMinHeight(node.second))
  }
  return getLayoutMinHeight(node.first) + getLayoutMinHeight(node.second)
}

export function collectLayoutPanelIds(node: WorkspaceLayoutNode | null, out: string[] = []): string[] {
  if (!node) return out
  if (node.type === 'panel') {
    out.push(node.id)
    return out
  }
  collectLayoutPanelIds(node.first, out)
  collectLayoutPanelIds(node.second, out)
  return out
}

export function layoutContainsPanel(node: WorkspaceLayoutNode | null, panelId: string): boolean {
  if (!node) return false
  if (node.type === 'panel') return node.id === panelId
  return layoutContainsPanel(node.first, panelId) || layoutContainsPanel(node.second, panelId)
}

/** 四方向落点判定：与终端停靠同语言（归一化到面板矩形，边缘 22%，中心/过远无效）。 */
export function resolveWorkspaceDropZone(clientX: number, clientY: number, rect: DropRectLike, zoneRatio = WORKSPACE_DROP_ZONE_RATIO): WorkspaceDropZone | null {
  if (rect.width <= 0 || rect.height <= 0) return null
  const x = (clientX - rect.left) / rect.width
  const y = (clientY - rect.top) / rect.height
  if (x < -0.15 || x > 1.15 || y < -0.15 || y > 1.15) return null
  const distances: Record<WorkspaceDropZone, number> = { top: y, bottom: 1 - y, left: x, right: 1 - x }
  const order: readonly WorkspaceDropZone[] = ['top', 'bottom', 'left', 'right']
  let best: WorkspaceDropZone = 'top'
  for (const zone of order) {
    if (distances[zone] < distances[best]) best = zone
  }
  return distances[best] <= zoneRatio ? best : null
}

/** 拆分方向容量守卫：拆分方向的半尺寸 ≥ 100，另一维也需 ≥ 100。 */
export function canSplitPanelRect(rect: DropRectLike, zone: WorkspaceDropZone): boolean {
  if (rect.width < CODE_WORKSPACE_MIN_PANEL_SIZE || rect.height < CODE_WORKSPACE_MIN_PANEL_SIZE) return false
  if (zone === 'left' || zone === 'right') return rect.width / 2 >= CODE_WORKSPACE_MIN_PANEL_SIZE
  return rect.height / 2 >= CODE_WORKSPACE_MIN_PANEL_SIZE
}

/** 空工作区新增守卫：可用宽高都需 ≥ 100。 */
export function canCreateWorkspaceInEmpty(availableWidth: number, availableHeight: number): boolean {
  return availableWidth >= CODE_WORKSPACE_MIN_PANEL_SIZE && availableHeight >= CODE_WORKSPACE_MIN_PANEL_SIZE
}

function replacePanelLeaf(node: WorkspaceLayoutNode, targetId: string, createReplacement: (target: WorkspaceLayoutNode) => WorkspaceLayoutNode): { node: WorkspaceLayoutNode; changed: boolean } {
  if (node.type === 'panel') {
    if (node.id !== targetId) return { node, changed: false }
    return { node: createReplacement(node), changed: true }
  }
  const first = replacePanelLeaf(node.first, targetId, createReplacement)
  if (first.changed) return { node: { ...node, first: first.node }, changed: true }
  const second = replacePanelLeaf(node.second, targetId, createReplacement)
  if (second.changed) return { node: { ...node, second: second.node }, changed: true }
  return { node, changed: false }
}

function zoneToSplit(zone: WorkspaceDropZone): { direction: WorkspaceSplitDirection; newFirst: boolean } {
  if (zone === 'left') return { direction: 'horizontal', newFirst: true }
  if (zone === 'right') return { direction: 'horizontal', newFirst: false }
  if (zone === 'top') return { direction: 'vertical', newFirst: true }
  return { direction: 'vertical', newFirst: false }
}

/** 在已有布局的某个面板边缘插入新面板（拆分该叶子；新拆分默认均分）。 */
export function insertPanelIntoLayout(state: CodeWorkspaceRailState, panel: CodeWorkspacePanel, target: WorkspaceInsertTarget): CodeWorkspaceRailState | null {
  if (!state.layout) return null
  if (state.panels.some((item) => item.id === panel.id)) return null
  const { direction, newFirst } = zoneToSplit(target.zone)
  const result = replacePanelLeaf(state.layout, target.panelId, () => {
    const newLeaf: WorkspaceLayoutNode = { type: 'panel', id: panel.id }
    return {
      type: 'split',
      id: `split:${panel.id}`,
      direction,
      first: newFirst ? newLeaf : { type: 'panel', id: target.panelId },
      second: newFirst ? { type: 'panel', id: target.panelId } : newLeaf,
      ratio: 0.5,
    }
  })
  if (!result.changed) return null
  return {
    ...state,
    panels: [...state.panels, panel],
    layout: result.node,
  }
}

export function createRootPanelState(state: CodeWorkspaceRailState, panel: CodeWorkspacePanel): CodeWorkspaceRailState {
  return {
    ...state,
    panels: [panel],
    layout: { type: 'panel', id: panel.id },
  }
}

function removePanelLeaf(node: WorkspaceLayoutNode, panelId: string): { node: WorkspaceLayoutNode | null; changed: boolean } {
  if (node.type === 'panel') {
    if (node.id !== panelId) return { node, changed: false }
    return { node: null, changed: true }
  }
  const first = removePanelLeaf(node.first, panelId)
  if (first.changed) {
    if (!first.node) return { node: node.second, changed: true }
    return { node: { ...node, first: first.node }, changed: true }
  }
  const second = removePanelLeaf(node.second, panelId)
  if (second.changed) {
    if (!second.node) return { node: node.first, changed: true }
    return { node: { ...node, second: second.node }, changed: true }
  }
  return { node, changed: false }
}

export function removePanelFromLayout(state: CodeWorkspaceRailState, panelId: string): CodeWorkspaceRailState {
  if (!state.layout) return state
  const result = removePanelLeaf(state.layout, panelId)
  if (!result.changed) return state
  const layout = result.node
  if (!layout) {
    return { ...state, layout: null, panels: [] }
  }
  return {
    ...state,
    panels: state.panels.filter((item) => item.id !== panelId),
    layout,
  }
}

/** 移动面板：先从原位置移除（兄弟上提折叠），再按落点方向拆分目标面板。 */
export function movePanelInLayout(state: CodeWorkspaceRailState, panelId: string, targetPanelId: string, zone: WorkspaceDropZone): CodeWorkspaceRailState {
  if (panelId === targetPanelId) return state
  const panel = state.panels.find((item) => item.id === panelId)
  if (!panel || !state.layout) return state
  if (!layoutContainsPanel(state.layout, targetPanelId)) return state
  const removed = removePanelFromLayout(state, panelId)
  if (!removed.layout) return state
  const inserted = insertPanelIntoLayout(removed, panel, { panelId: targetPanelId, zone })
  return inserted ?? state
}

/** 外部入口（md 链接「在工作区打开」等）无指针落点时的追加规则：优先在根布局右侧拆分，其次下方。 */
export function appendPanelAtRoot(state: CodeWorkspaceRailState, panel: CodeWorkspacePanel, containerWidth: number, containerHeight: number): CodeWorkspaceRailState | null {
  if (state.panels.some((item) => item.id === panel.id)) return null
  if (!state.layout) return createRootPanelState(state, panel)
  const currentLayout = state.layout
  const minWidth = getLayoutMinWidth(currentLayout)
  const minHeight = getLayoutMinHeight(currentLayout)
  const minNew = CODE_WORKSPACE_MIN_PANEL_SIZE
  const newLeaf: WorkspaceLayoutNode = { type: 'panel', id: panel.id }
  if (containerWidth >= minWidth + minNew && containerHeight >= Math.max(minHeight, minNew)) {
    return {
      ...state,
      panels: [...state.panels, panel],
      layout: {
        type: 'split',
        id: `split:${panel.id}`,
        direction: 'horizontal',
        first: currentLayout,
        second: newLeaf,
        ratio: 0.5,
      },
    }
  }
  if (containerHeight >= minHeight + minNew && containerWidth >= Math.max(minWidth, minNew)) {
    return {
      ...state,
      panels: [...state.panels, panel],
      layout: {
        type: 'split',
        id: `split:${panel.id}`,
        direction: 'vertical',
        first: currentLayout,
        second: newLeaf,
        ratio: 0.5,
      },
    }
  }
  return null
}

function updateSplitRatioNode(node: WorkspaceLayoutNode, splitId: string, ratio: number): { node: WorkspaceLayoutNode; changed: boolean } {
  if (node.type === 'panel') return { node, changed: false }
  let current = node
  if (current.id === splitId) {
    const nextRatio = Number.isFinite(ratio) ? clamp(ratio, 0.05, 0.95) : current.ratio
    if (nextRatio === current.ratio) return { node, changed: false }
    current = { ...current, ratio: nextRatio }
    return { node: current, changed: true }
  }
  const first = updateSplitRatioNode(current.first, splitId, ratio)
  if (first.changed) return { node: { ...current, first: first.node }, changed: true }
  const second = updateSplitRatioNode(current.second, splitId, ratio)
  if (second.changed) return { node: { ...current, second: second.node }, changed: true }
  return { node, changed: false }
}

export function setLayoutSplitRatio(layout: WorkspaceLayoutNode | null, splitId: string, ratio: number): WorkspaceLayoutNode | null {
  if (!layout) return layout
  const result = updateSplitRatioNode(layout, splitId, ratio)
  return result.changed ? result.node : layout
}

/** 按容器像素长度把分隔条比例钳制在两侧最小尺寸允许的区间内。 */
export function clampSplitRatioForContainer(ratio: number, firstMin: number, secondMin: number, containerSize: number): number {
  if (!Number.isFinite(ratio)) return 0.5
  if (!Number.isFinite(containerSize) || containerSize <= 0) return clamp(ratio, 0.05, 0.95)
  if (containerSize <= firstMin + secondMin) {
    return clamp(firstMin / (firstMin + secondMin), 0.05, 0.95)
  }
  const minRatio = firstMin / containerSize
  const maxRatio = 1 - secondMin / containerSize
  return clamp(ratio, Math.max(0.05, minRatio), Math.min(0.95, maxRatio))
}

export const WORKSPACE_SPLIT_DIVIDER_SIZE = 5

export type WorkspaceLeafGeometry = { panelId: string; rect: DropRectLike }
export type WorkspaceDividerGeometry = {
  splitId: string
  direction: WorkspaceSplitDirection
  /** split 容器矩形：拖拽分隔条时按这个矩形算比例。 */
  frame: DropRectLike
  /** 分隔条相对 frame 的位置。 */
  divider: DropRectLike
  firstNode: WorkspaceLayoutNode
  secondNode: WorkspaceLayoutNode
}
export type WorkspaceLayoutGeometry = {
  leaves: WorkspaceLeafGeometry[]
  dividers: WorkspaceDividerGeometry[]
}

/**
 * 把 2D 布局树摊平成绝对定位矩形。渲染时每个面板都是稳定 key 的同级元素，
 * 拆分/追加面板只改变位置和分隔条，不会把既有面板组件整棵卸载重建（避免编辑器刷新）。
 */
export function computeWorkspaceLayoutGeometry(node: WorkspaceLayoutNode | null, container: DropRectLike): WorkspaceLayoutGeometry {
  const leaves: WorkspaceLeafGeometry[] = []
  const dividers: WorkspaceDividerGeometry[] = []
  const walk = (current: WorkspaceLayoutNode, rect: DropRectLike) => {
    if (current.type === 'panel') {
      leaves.push({ panelId: current.id, rect })
      return
    }
    const horizontal = current.direction === 'horizontal'
    const containerSize = Math.max(0, (horizontal ? rect.width : rect.height) - WORKSPACE_SPLIT_DIVIDER_SIZE)
    const firstMin = horizontal ? getLayoutMinWidth(current.first) : getLayoutMinHeight(current.first)
    const secondMin = horizontal ? getLayoutMinWidth(current.second) : getLayoutMinHeight(current.second)
    const ratio = clampSplitRatioForContainer(current.ratio, firstMin, secondMin, containerSize)
    const firstSize = containerSize * ratio
    const secondSize = Math.max(0, containerSize - firstSize)
    if (horizontal) {
      walk(current.first, { left: rect.left, top: rect.top, width: firstSize, height: rect.height })
      dividers.push({
        splitId: current.id,
        direction: current.direction,
        frame: rect,
        divider: { left: firstSize, top: 0, width: WORKSPACE_SPLIT_DIVIDER_SIZE, height: rect.height },
        firstNode: current.first,
        secondNode: current.second,
      })
      walk(current.second, { left: rect.left + firstSize + WORKSPACE_SPLIT_DIVIDER_SIZE, top: rect.top, width: secondSize, height: rect.height })
    } else {
      walk(current.first, { left: rect.left, top: rect.top, width: rect.width, height: firstSize })
      dividers.push({
        splitId: current.id,
        direction: current.direction,
        frame: rect,
        divider: { left: 0, top: firstSize, width: rect.width, height: WORKSPACE_SPLIT_DIVIDER_SIZE },
        firstNode: current.first,
        secondNode: current.second,
      })
      walk(current.second, { left: rect.left, top: rect.top + firstSize + WORKSPACE_SPLIT_DIVIDER_SIZE, width: rect.width, height: secondSize })
    }
  }
  if (node) walk(node, container)
  return { leaves, dividers }
}

function normalizePanelEntry(raw: unknown): CodeWorkspacePanel | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (!id) return null
  if (record.kind === 'file') {
    const relativePath = typeof record.relativePath === 'string' ? normalizeDropPath(record.relativePath) : ''
    if (!relativePath || relativePath.endsWith('/')) return null
    return { id, kind: 'file', relativePath }
  }
  if (record.kind === 'folder' && Array.isArray(record.relativePaths)) {
    const relativePaths = normalizeDroppedPaths(record.relativePaths.filter((item): item is string => typeof item === 'string'))
    if (relativePaths.length === 0) return null
    return { id, kind: 'folder', relativePaths }
  }
  if (record.kind === 'snapshot') {
    const transcriptId = typeof record.transcriptId === 'string' ? record.transcriptId.trim() : ''
    const referenceId = typeof record.referenceId === 'string' ? record.referenceId.trim() : ''
    const relativePath = typeof record.relativePath === 'string' ? normalizeDropPath(record.relativePath) : ''
    if (!transcriptId || !referenceId || !relativePath || relativePath.endsWith('/')) return null
    return { id, kind: 'snapshot', transcriptId, referenceId, relativePath }
  }
  if (record.kind === 'terminal') {
    const processKey = typeof record.processKey === 'string' ? record.processKey.trim() : ''
    return { id, kind: 'terminal', processKey: processKey || null }
  }
  return null
}

function normalizeLayoutNode(raw: unknown, panelsById: ReadonlyMap<string, CodeWorkspacePanel>, usedPanelIds: Set<string>, seenSplitIds: Set<string>): WorkspaceLayoutNode | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (record.type === 'panel') {
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id || !panelsById.has(id) || usedPanelIds.has(id)) return null
    usedPanelIds.add(id)
    return { type: 'panel', id }
  }
  if (record.type === 'split') {
    if (record.direction !== 'horizontal' && record.direction !== 'vertical') return null
    const first = normalizeLayoutNode(record.first, panelsById, usedPanelIds, seenSplitIds)
    const second = normalizeLayoutNode(record.second, panelsById, usedPanelIds, seenSplitIds)
    if (!first) return second
    if (!second) return first
    const rawId = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : ''
    const splitId = rawId && !seenSplitIds.has(rawId) ? rawId : `split:restored-${seenSplitIds.size + 1}`
    seenSplitIds.add(splitId)
    const ratio = typeof record.ratio === 'number' && Number.isFinite(record.ratio) ? clamp(record.ratio, 0.05, 0.95) : 0.5
    return {
      type: 'split',
      id: splitId,
      direction: record.direction,
      first,
      second,
      ratio,
    }
  }
  return null
}

/** 持久化/外部输入归一化：校验面板与布局树引用、去重叶节点、丢弃无效条目。 */
export function normalizeWorkspaceRailState(raw: unknown): CodeWorkspaceRailState {
  if (!raw || typeof raw !== 'object') return createEmptyWorkspaceRailState()
  const record = raw as Record<string, unknown>
  const rawWidth = typeof record.workspaceWidth === 'number' && Number.isFinite(record.workspaceWidth) ? record.workspaceWidth : CODE_WORKSPACE_DEFAULT_WIDTH
  const workspaceWidth = clamp(Math.round(rawWidth), CODE_WORKSPACE_MIN_PANEL_SIZE, 4000)

  const rawPanels = Array.isArray(record.panels) ? record.panels : []
  const panels: CodeWorkspacePanel[] = []
  const panelsById = new Map<string, CodeWorkspacePanel>()
  const boundTerminalKeys = new Set<string>()
  for (const entry of rawPanels) {
    const panel = normalizePanelEntry(entry)
    if (!panel || panelsById.has(panel.id)) continue
    // 同一托管终端只允许绑定一个终端面板（避免同一进程双开挂载）：恢复时重复绑定回落为空面板。
    const normalizedPanel: CodeWorkspacePanel = panel.kind === 'terminal' && panel.processKey && boundTerminalKeys.has(panel.processKey) ? { ...panel, processKey: null } : panel
    if (normalizedPanel.kind === 'terminal' && normalizedPanel.processKey) boundTerminalKeys.add(normalizedPanel.processKey)
    panels.push(normalizedPanel)
    panelsById.set(normalizedPanel.id, normalizedPanel)
  }

  const usedPanelIds = new Set<string>()
  const seenSplitIds = new Set<string>()
  const layout = normalizeLayoutNode(record.layout, panelsById, usedPanelIds, seenSplitIds)
  if (!layout) {
    return { version: CODE_WORKSPACE_RAIL_VERSION, workspaceWidth, panels: [], layout: null, collapsed: false }
  }
  return {
    version: CODE_WORKSPACE_RAIL_VERSION,
    workspaceWidth: Math.max(workspaceWidth, getLayoutMinWidth(layout)),
    panels: panels.filter((panel) => usedPanelIds.has(panel.id)),
    layout,
    collapsed: record.collapsed === true,
  }
}

export function normalizeWorkspaceEntryPath(entry: string): string {
  const collapsed = entry
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^(\.\/)+/, '')
  if (!collapsed) return ''
  const isDir = collapsed.endsWith('/')
  const trimmed = collapsed
  const stripped = trimmed.replace(/\/+$/, '')
  if (!stripped) return ''
  return isDir ? `${stripped}/` : stripped
}

/** 多选合并面板：按所选项裁剪整项目树——文件项为叶子、选中目录保留子树、祖先目录仅保留通向所选项的分支。 */
export function buildSelectionScopedTreeNodes(nodes: ProjectFileNode[], entries: readonly string[]): ProjectFileNode[] {
  const selectedFiles = new Set<string>()
  const selectedDirs: string[] = []
  for (const raw of entries) {
    const entry = normalizeWorkspaceEntryPath(raw)
    if (!entry) continue
    if (entry.endsWith('/')) selectedDirs.push(entry.slice(0, -1))
    else selectedFiles.add(entry)
  }
  if (selectedFiles.size === 0 && selectedDirs.length === 0) return []
  const isDirSelectedOrInside = (path: string) => selectedDirs.some((dir) => path === dir || path.startsWith(`${dir}/`))
  const isAncestorOfSelection = (dirPath: string) => {
    const prefix = `${dirPath}/`
    for (const file of selectedFiles) {
      if (file.startsWith(prefix)) return true
    }
    return selectedDirs.some((dir) => dir.startsWith(prefix))
  }
  const filterNode = (node: ProjectFileNode): ProjectFileNode | null => {
    const path = node.relativePath
    if (node.kind === 'file') {
      return selectedFiles.has(path) || isDirSelectedOrInside(path) ? node : null
    }
    if (isDirSelectedOrInside(path)) return node
    if (!isAncestorOfSelection(path)) return null
    const rawChildren = node.children
    if (!rawChildren || rawChildren.length === 0) {
      return rawChildren && rawChildren.length === 0 ? null : { ...node, children: undefined, hasChildren: Boolean(node.hasChildren) }
    }
    const filteredChildren = rawChildren.map(filterNode).filter((child): child is ProjectFileNode => Boolean(child))
    if (filteredChildren.length === 0) return null
    return { ...node, children: filteredChildren, hasChildren: true }
  }
  return nodes.map(filterNode).filter((node): node is ProjectFileNode => Boolean(node))
}
