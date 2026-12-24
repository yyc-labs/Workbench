import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const model = loadTsModule('src/core/renderer/pages/code/code.workspaceRailModel.ts')

const {
  buildPanelFromPaths,
  canCreateWorkspaceInEmpty,
  canSplitPanelRect,
  clampSplitRatioForContainer,
  collectLayoutPanelIds,
  createEmptyWorkspaceRailState,
  createRootPanelState,
  getLayoutMinHeight,
  getLayoutMinWidth,
  insertPanelIntoLayout,
  mergePathsIntoPanel,
  movePanelInLayout,
  normalizeWorkspaceRailState,
  removePanelFromLayout,
  replaceLastPanelWithFile,
  replaceLastPanelWithSnapshot,
  resolveWorkspaceDropZone,
  setLayoutSplitRatio,
  appendPanelAtRoot,
  computeWorkspaceLayoutGeometry,
  buildSelectionScopedTreeNodes,
  normalizeWorkspaceEntryPath,
} = model

function panel(id) {
  return { id, kind: 'file', relativePath: `${id}.md` }
}

test('buildPanelFromPaths classifies single file, single folder and multi-selection merge', () => {
  assert.deepEqual(buildPanelFromPaths(['src/a.ts'], 'p1'), { id: 'p1', kind: 'file', relativePath: 'src/a.ts' })
  assert.deepEqual(buildPanelFromPaths(['src\\dir\\'], 'p2'), { id: 'p2', kind: 'folder', relativePaths: ['src/dir/'] })
  assert.deepEqual(buildPanelFromPaths(['src/a.ts', 'src/dir/', 'src/a.ts', 'README.md'], 'p3'), {
    id: 'p3',
    kind: 'folder',
    relativePaths: ['src/a.ts', 'src/dir/', 'README.md'],
  })
  assert.equal(buildPanelFromPaths([], 'p4'), null)
  assert.equal(buildPanelFromPaths(['../escape'], 'p5'), null)
})

test('layout min sizes follow 100px floor for horizontal and vertical splits', () => {
  const leaf = { type: 'panel', id: 'a' }
  assert.equal(getLayoutMinWidth(leaf), 100)
  assert.equal(getLayoutMinHeight(leaf), 100)
  const horizontal = { type: 'split', id: 's', direction: 'horizontal', first: leaf, second: { type: 'panel', id: 'b' }, ratio: 0.5 }
  assert.equal(getLayoutMinWidth(horizontal), 200)
  assert.equal(getLayoutMinHeight(horizontal), 100)
  const vertical = { type: 'split', id: 's2', direction: 'vertical', first: leaf, second: { type: 'panel', id: 'b' }, ratio: 0.5 }
  assert.equal(getLayoutMinWidth(vertical), 100)
  assert.equal(getLayoutMinHeight(vertical), 200)
})

test('resolveWorkspaceDropZone picks nearest edge within 22% and rejects center', () => {
  const rect = { left: 100, top: 50, width: 400, height: 300 }
  assert.equal(resolveWorkspaceDropZone(110, 200, rect), 'left')
  assert.equal(resolveWorkspaceDropZone(490, 200, rect), 'right')
  assert.equal(resolveWorkspaceDropZone(300, 55, rect), 'top')
  assert.equal(resolveWorkspaceDropZone(300, 345, rect), 'bottom')
  assert.equal(resolveWorkspaceDropZone(300, 200, rect), null)
  assert.equal(resolveWorkspaceDropZone(1200, 200, rect), null)
})

test('capacity guards enforce 100px minimum on split and empty creation', () => {
  const rect = { left: 0, top: 0, width: 220, height: 240 }
  assert.equal(canSplitPanelRect(rect, 'left'), true)
  assert.equal(canSplitPanelRect({ ...rect, width: 199 }, 'left'), false)
  assert.equal(canSplitPanelRect(rect, 'top'), true)
  assert.equal(canSplitPanelRect({ ...rect, height: 199 }, 'top'), false)
  assert.equal(canSplitPanelRect({ ...rect, height: 90 }, 'left'), false)
  assert.equal(canCreateWorkspaceInEmpty(100, 100), true)
  assert.equal(canCreateWorkspaceInEmpty(99, 120), false)
  assert.equal(canCreateWorkspaceInEmpty(120, 99), false)
})

test('insertPanelIntoLayout splits target in requested direction and keeps new panel on that side', () => {
  const base = createRootPanelState(createEmptyWorkspaceRailState(), panel('a'))
  const right = insertPanelIntoLayout(base, panel('b'), { panelId: 'a', zone: 'right' })
  assert.ok(right)
  assert.equal(right.layout.type, 'split')
  assert.equal(right.layout.direction, 'horizontal')
  assert.equal(right.layout.first.id, 'a')
  assert.equal(right.layout.second.id, 'b')
  assert.equal(right.layout.ratio, 0.5)
  assert.deepEqual(
    right.panels.map((item) => item.id),
    ['a', 'b'],
  )

  const left = insertPanelIntoLayout(base, panel('b'), { panelId: 'a', zone: 'left' })
  assert.equal(left.layout.first.id, 'b')
  assert.equal(left.layout.second.id, 'a')

  const top = insertPanelIntoLayout(base, panel('b'), { panelId: 'a', zone: 'top' })
  assert.equal(top.layout.direction, 'vertical')
  assert.equal(top.layout.first.id, 'b')
  assert.equal(top.layout.second.id, 'a')

  const bottom = insertPanelIntoLayout(base, panel('b'), { panelId: 'a', zone: 'bottom' })
  assert.equal(bottom.layout.first.id, 'a')
  assert.equal(bottom.layout.second.id, 'b')
  assert.equal(insertPanelIntoLayout(base, panel('b'), { panelId: 'missing', zone: 'right' }), null)
})

test('removePanelFromLayout collapses the sibling upward and clears empty state', () => {
  let state = createRootPanelState(createEmptyWorkspaceRailState(), panel('a'))
  state = insertPanelIntoLayout(state, panel('b'), { panelId: 'a', zone: 'right' })
  const afterRemove = removePanelFromLayout(state, 'b')
  assert.deepEqual(afterRemove.layout, { type: 'panel', id: 'a' })
  assert.deepEqual(
    afterRemove.panels.map((item) => item.id),
    ['a'],
  )
  const empty = removePanelFromLayout(afterRemove, 'a')
  assert.equal(empty.layout, null)
  assert.deepEqual(empty.panels, [])
})

test('movePanelInLayout docks source to another panel edge and drops no-op moves', () => {
  let state = createRootPanelState(createEmptyWorkspaceRailState(), panel('a'))
  state = insertPanelIntoLayout(state, panel('b'), { panelId: 'a', zone: 'right' })
  const moved = movePanelInLayout(state, 'a', 'b', 'bottom')
  assert.ok(moved)
  assert.equal(moved.layout.id, 'split:a')
  assert.equal(moved.layout.direction, 'vertical')
  assert.equal(moved.layout.first.id, 'b') // old split collapsed to b
  assert.equal(moved.layout.second.id, 'a')
  assert.deepEqual(moved.panels.map((item) => item.id).sort(), ['a', 'b'])
  assert.equal(movePanelInLayout(state, 'a', 'a', 'right'), state)
})

test('appendPanelAtRoot prefers horizontal split then vertical based on container size', () => {
  const base = createRootPanelState(createEmptyWorkspaceRailState(), panel('a'))
  const wide = appendPanelAtRoot(base, panel('b'), 500, 300)
  assert.equal(wide.layout.direction, 'horizontal')
  assert.equal(wide.layout.second.id, 'b')
  const narrow = appendPanelAtRoot(base, panel('b'), 150, 500)
  assert.equal(narrow.layout.direction, 'vertical')
  assert.equal(appendPanelAtRoot(base, panel('b'), 150, 150), null)
  const empty = appendPanelAtRoot(createEmptyWorkspaceRailState(), panel('a'), 0, 0)
  assert.deepEqual(empty.layout, { type: 'panel', id: 'a' })
})

test('setLayoutSplitRatio clamps ratio and clampSplitRatioForContainer respects min sizes', () => {
  const base = createRootPanelState(createEmptyWorkspaceRailState(), panel('a'))
  const split = insertPanelIntoLayout(base, panel('b'), { panelId: 'a', zone: 'right' })
  const updated = setLayoutSplitRatio(split.layout, split.layout.id, 0.99)
  assert.equal(updated.ratio, 0.95)
  assert.equal(clampSplitRatioForContainer(0.1, 100, 100, 400), 0.25)
  assert.equal(clampSplitRatioForContainer(0.9, 100, 100, 400), 0.75)
  assert.equal(clampSplitRatioForContainer(0.5, 100, 100, 150), 0.5)
})

test('normalizeWorkspaceRailState drops invalid panels and dangling layout leaves', () => {
  const normalized = normalizeWorkspaceRailState({
    version: 1,
    workspaceWidth: 360,
    panels: [
      { id: 'a', kind: 'file', relativePath: 'src/a.ts' },
      { id: 'b', kind: 'folder', relativePaths: ['src/dir/', 'src/x.ts'] },
      { id: 'bad', kind: 'file', relativePath: '' },
      { id: 'a', kind: 'file', relativePath: 'dup.ts' },
    ],
    layout: {
      type: 'split',
      id: 's1',
      direction: 'horizontal',
      ratio: 0.3,
      first: { type: 'panel', id: 'a' },
      second: {
        type: 'split',
        id: 's2',
        direction: 'vertical',
        ratio: 2,
        first: { type: 'panel', id: 'missing' },
        second: { type: 'panel', id: 'b' },
      },
    },
  })
  assert.equal(normalized.workspaceWidth, 360)
  assert.deepEqual(
    normalized.panels.map((item) => item.id),
    ['a', 'b'],
  )
  assert.equal(normalized.layout.type, 'split')
  assert.equal(normalized.layout.second.id, 'b')
  assert.equal(normalized.collapsed, false)
  const empty = normalizeWorkspaceRailState({ panels: [{ id: 'a', kind: 'file', relativePath: 'a.ts' }], layout: null })
  assert.deepEqual(empty.panels, [])
  assert.equal(empty.layout, null)
  assert.equal(normalizeWorkspaceRailState('broken').layout, null)
})

test('workspace width survives clearing all panels and restoring an empty rail', () => {
  const empty = normalizeWorkspaceRailState({ workspaceWidth: 560, panels: [], layout: null })
  assert.equal(empty.workspaceWidth, 560)
  assert.equal(empty.layout, null)

  const state = createRootPanelState(createEmptyWorkspaceRailState(), { id: 'a', kind: 'file', relativePath: 'a.ts' })
  const widened = { ...state, workspaceWidth: 560 }
  const cleared = removePanelFromLayout(widened, 'a')
  assert.equal(cleared.layout, null)
  assert.equal(cleared.workspaceWidth, 560)
  assert.equal(normalizeWorkspaceRailState(cleared).workspaceWidth, 560)
})

test('normalizeWorkspaceRailState restores collapsed flag and defaults old data to expanded', () => {
  const collapsed = normalizeWorkspaceRailState({
    workspaceWidth: 320,
    collapsed: true,
    panels: [{ id: 'a', kind: 'file', relativePath: 'src/a.ts' }],
    layout: { type: 'panel', id: 'a' },
  })
  assert.equal(collapsed.collapsed, true)
  assert.equal(createEmptyWorkspaceRailState().collapsed, false)
  assert.equal(normalizeWorkspaceRailState({ collapsed: 'yes', panels: [], layout: null }).collapsed, false)
})

test('terminal panels persist processKey, reject blank keys and dedupe duplicate bindings', () => {
  const normalized = normalizeWorkspaceRailState({
    version: 1,
    workspaceWidth: 360,
    panels: [
      { id: 't1', kind: 'terminal', processKey: ' p::float::1 ' },
      { id: 't2', kind: 'terminal', processKey: '' },
      { id: 't3', kind: 'terminal', processKey: 'p::float::1' },
      { id: 't4', kind: 'terminal', processKey: 42 },
    ],
    layout: {
      type: 'split',
      id: 's1',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'panel', id: 't1' },
      second: {
        type: 'split',
        id: 's2',
        direction: 'vertical',
        ratio: 0.5,
        first: { type: 'panel', id: 't2' },
        second: {
          type: 'split',
          id: 's3',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'panel', id: 't3' },
          second: { type: 'panel', id: 't4' },
        },
      },
    },
  })
  assert.deepEqual(
    normalized.panels.map((item) => [item.id, item.kind, item.processKey]),
    [
      ['t1', 'terminal', 'p::float::1'],
      ['t2', 'terminal', null],
      ['t3', 'terminal', null],
      ['t4', 'terminal', null],
    ],
  )
  assert.deepEqual(collectLayoutPanelIds(normalized.layout), ['t1', 't2', 't3', 't4'])
})

test('terminal panels join 2D layout and refuse path merge', () => {
  const terminal = { id: 'term', kind: 'terminal', processKey: 'p::float::1' }
  const base = createRootPanelState(createEmptyWorkspaceRailState(), panel('a'))
  const split = insertPanelIntoLayout(base, terminal, { panelId: 'a', zone: 'right' })
  assert.ok(split)
  assert.equal(split.layout.second.id, 'term')
  assert.equal(mergePathsIntoPanel(split, 'term', ['src/a.ts']), null)
  const appended = appendPanelAtRoot(base, terminal, 500, 300)
  assert.equal(appended.layout.second.id, 'term')
})

test('snapshot 面板可持久化归一化并拒绝缺字段条目', () => {
  const normalized = normalizeWorkspaceRailState({
    version: 1,
    workspaceWidth: 360,
    panels: [
      { id: 's1', kind: 'snapshot', transcriptId: 'ts-file-a', referenceId: 'ts-file-a-ref-1', relativePath: 'src\\a.ts' },
      { id: 'bad1', kind: 'snapshot', transcriptId: '', referenceId: 'r', relativePath: 'src/a.ts' },
      { id: 'bad2', kind: 'snapshot', transcriptId: 't', referenceId: 'r', relativePath: 'src/dir/' },
    ],
    layout: {
      type: 'panel',
      id: 's1',
    },
  })
  assert.deepEqual(normalized.panels, [{ id: 's1', kind: 'snapshot', transcriptId: 'ts-file-a', referenceId: 'ts-file-a-ref-1', relativePath: 'src/a.ts' }])
  assert.equal(normalizeWorkspaceRailState({ panels: [{ id: 'bad1', kind: 'snapshot' }], layout: { type: 'panel', id: 'bad1' } }).layout, null)
})

function selectedTree() {
  const file = (name, parent) => ({ name, relativePath: parent ? `${parent}/${name}` : name, kind: 'file' })
  const dir = (name, parent, children, hasChildren = true) => ({ name, relativePath: parent ? `${parent}/${name}` : name, kind: 'directory', hasChildren, children })
  return [dir('src', '', [file('a.ts', 'src'), dir('dir', 'src', [file('b.ts', 'src/dir'), file('c.ts', 'src/dir')]), file('other.ts', 'src')]), dir('docs', '', [file('guide.md', 'docs')]), { name: 'lazy', relativePath: 'lazy', kind: 'directory', hasChildren: true }]
}

test('normalizeWorkspaceEntryPath 统一斜杠并保留目录尾斜杠', () => {
  assert.equal(normalizeWorkspaceEntryPath('  src\\dir\\  '), 'src/dir/')
  assert.equal(normalizeWorkspaceEntryPath('./src//a.ts'), 'src/a.ts')
  assert.equal(normalizeWorkspaceEntryPath('D:\\proj\\src\\a.ts'), 'D:/proj/src/a.ts')
  assert.equal(normalizeWorkspaceEntryPath('   '), '')
  assert.equal(normalizeWorkspaceEntryPath('/'), '')
})

test('mergePathsIntoPanel 并入路径、复用 id 且不破坏布局', () => {
  const base = createRootPanelState(createEmptyWorkspaceRailState(), { id: 'a', kind: 'file', relativePath: 'src/a.ts' })
  const merged = mergePathsIntoPanel(base, 'a', ['src/b.ts', 'src\\a.ts', 'src/dir/', '../escape'])
  assert.ok(merged)
  assert.deepEqual(merged.panels[0], { id: 'a', kind: 'folder', relativePaths: ['src/a.ts', 'src/b.ts', 'src/dir/'] })
  assert.deepEqual(merged.layout, base.layout, '布局树保持原引用')

  const noop = mergePathsIntoPanel(base, 'a', ['src/a.ts', 'src\\a.ts'])
  assert.equal(noop, base)
  assert.equal(mergePathsIntoPanel(base, 'missing', ['x.ts']), null)

  const folder = createRootPanelState(createEmptyWorkspaceRailState(), { id: 'f', kind: 'folder', relativePaths: ['src/dir/'] })
  const grown = mergePathsIntoPanel(folder, 'f', ['src/dir/', 'docs/'])
  assert.deepEqual(grown.panels[0].relativePaths, ['src/dir/', 'docs/'])
})

test('buildSelectionScopedTreeNodes 裁剪祖先链并保留选中文件叶子', () => {
  const result = buildSelectionScopedTreeNodes(selectedTree(), ['src/a.ts'])
  assert.equal(result.length, 1)
  assert.equal(result[0].relativePath, 'src')
  assert.deepEqual(
    result[0].children.map((node) => node.relativePath),
    ['src/a.ts'],
  )
})

test('buildSelectionScopedTreeNodes 选中目录保留完整子树', () => {
  const result = buildSelectionScopedTreeNodes(selectedTree(), ['src/dir/'])
  assert.equal(result.length, 1)
  assert.equal(result[0].children.length, 1)
  assert.equal(result[0].children[0].relativePath, 'src/dir')
  assert.deepEqual(
    result[0].children[0].children.map((node) => node.relativePath),
    ['src/dir/b.ts', 'src/dir/c.ts'],
  )
})

test('buildSelectionScopedTreeNodes 多选混合（文件 + 目录 + Windows 路径）合并裁剪', () => {
  const result = buildSelectionScopedTreeNodes(selectedTree(), ['src\\a.ts', 'docs/', 'src/a.ts'])
  assert.deepEqual(
    result.map((node) => node.relativePath),
    ['src', 'docs'],
  )
  assert.deepEqual(
    result[0].children.map((node) => node.relativePath),
    ['src/a.ts'],
  )
  assert.deepEqual(
    result[1].children.map((node) => node.relativePath),
    ['docs/guide.md'],
  )
})

test('buildSelectionScopedTreeNodes 保留未加载子树的祖先并在无选择时返回空', () => {
  const result = buildSelectionScopedTreeNodes(selectedTree(), ['lazy/child.ts'])
  assert.deepEqual(
    result.map((node) => node.relativePath),
    ['lazy'],
  )
  assert.equal(result[0].children, undefined)
  assert.equal(result[0].hasChildren, true)
  assert.deepEqual(buildSelectionScopedTreeNodes(selectedTree(), []), [])
  assert.deepEqual(buildSelectionScopedTreeNodes(selectedTree(), ['   ']), [])
})

test('replaceLastPanelWithFile 复用最后一个面板 id 与布局位置，不新增面板', () => {
  assert.equal(replaceLastPanelWithFile(createEmptyWorkspaceRailState(), 'README.md'), null)

  const first = panel('a')
  const second = panel('b')
  const state = appendPanelAtRoot(createRootPanelState(createEmptyWorkspaceRailState(), first), second, 800, 600)
  assert.ok(state)
  const next = replaceLastPanelWithFile(state, 'docs/guide.md')
  assert.ok(next)
  assert.equal(next.panels.length, 2)
  assert.deepEqual(next.panels[0], first)
  assert.deepEqual(next.panels[1], { id: second.id, kind: 'file', relativePath: 'docs/guide.md' })
  assert.equal(next.layout, state.layout)
  assert.equal(replaceLastPanelWithFile(next, 'docs/guide.md'), next)
})

test('replaceLastPanelWithSnapshot 替换转录只读快照面板并复用最后一个面板 id', () => {
  const state = appendPanelAtRoot(createRootPanelState(createEmptyWorkspaceRailState(), panel('a')), panel('b'), 800, 600)
  assert.ok(state)
  const snapshot = { transcriptId: 't1', referenceId: 'r1', relativePath: 'docs/readme.md' }
  const next = replaceLastPanelWithSnapshot(state, snapshot)
  assert.ok(next)
  assert.equal(next.panels.length, 2)
  assert.deepEqual(next.panels[0], panel('a'))
  assert.deepEqual(next.panels[1], { id: 'b', kind: 'snapshot', ...snapshot })
  assert.equal(next.layout, state.layout)
  assert.equal(replaceLastPanelWithSnapshot(next, snapshot), next)
})

test('computeWorkspaceLayoutGeometry 摊平嵌套拆分为稳定面板矩形与分隔条', () => {
  const container = { left: 0, top: 0, width: 500, height: 300 }
  const single = { type: 'panel', id: 'a' }
  const before = computeWorkspaceLayoutGeometry(single, container)
  assert.deepEqual(before.leaves, [{ panelId: 'a', rect: container }])
  assert.equal(before.dividers.length, 0)

  // 追加面板后原布局作为 first 被新 split 包裹：原有面板矩形仍完整覆盖容器，避免重建时闪烁。
  const appended = appendPanelAtRoot(createRootPanelState(createEmptyWorkspaceRailState(), panel('a')), panel('b'), 500, 300)
  assert.ok(appended)
  const after = computeWorkspaceLayoutGeometry(appended.layout, container)
  assert.deepEqual(
    after.leaves.map((leaf) => leaf.panelId),
    ['a', 'b'],
  )
  assert.equal(after.dividers.length, 1)
  const first = after.leaves[0].rect
  const divider = after.dividers[0].divider
  const second = after.leaves[1].rect
  assert.equal(first.width + divider.width + second.width, 500)
  assert.equal(first.height, 300)
  assert.equal(divider.width, 5)
  assert.equal(first.left, 0)
  assert.equal(divider.left, first.width)
  assert.equal(second.left, first.width + 5)

  // 在 first 内再做纵向拆分，分隔条与叶子均落在正确象限。
  const split = {
    type: 'split',
    id: 'split-nested',
    direction: 'vertical',
    first: { type: 'panel', id: 'a' },
    second: { type: 'panel', id: 'c' },
    ratio: 0.5,
  }
  const nested = computeWorkspaceLayoutGeometry(split, container)
  assert.deepEqual(
    nested.leaves.map((leaf) => leaf.panelId),
    ['a', 'c'],
  )
  assert.equal(nested.leaves[0].rect.height + nested.dividers[0].divider.height + nested.leaves[1].rect.height, 300)
  assert.equal(nested.dividers[0].divider.left, 0)
})
