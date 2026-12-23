import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const model = loadTsModule('src/core/renderer/pages/code/code.workingSets.model.ts')

const {
  CODE_WORKING_SET_MAX_SETS,
  CODE_WORKING_SET_MAX_PATHS_PER_SET,
  appendWorkingSetPaths,
  buildWorkingSetScope,
  collectPanelPaths,
  collectSelectionPaths,
  createEmptyWorkingSetsState,
  deleteWorkingSet,
  getActiveWorkingSet,
  isNodeInWorkingSetScope,
  normalizeWorkingSet,
  normalizeWorkingSetsState,
  renameWorkingSet,
  replaceWorkingSets,
  setActiveWorkingSet,
  upsertWorkingSet,
} = model

function set(id, name, paths) {
  return { id, name, paths }
}

test('normalizeWorkingSet rejects empty/invalid entries and dedupes paths', () => {
  assert.equal(normalizeWorkingSet(null), null)
  assert.equal(normalizeWorkingSet({ id: '', name: 'x', paths: ['a.ts'] }), null)
  assert.equal(normalizeWorkingSet({ id: 's1', name: '  ', paths: ['a.ts'] }), null)
  assert.equal(normalizeWorkingSet({ id: 's1', name: 'x', paths: [] }), null)
  assert.deepEqual(normalizeWorkingSet({ id: 's1', name: '  My set  ', paths: ['src\\a.ts', 'src/a.ts', '../escape', 'src/dir/'] }), {
    id: 's1',
    name: 'My set',
    paths: ['src/a.ts', 'src/dir/'],
  })
})

test('normalizeWorkingSetsState dedupes ids, caps size and fixes activeId', () => {
  const active = normalizeWorkingSetsState({
    sets: [set('s1', 'One', ['a.ts']), set('s1', 'Dup', ['b.ts']), set('s2', 'Two', ['c.ts'])],
    activeId: 's1',
  })
  assert.deepEqual(
    active.sets.map((item) => item.id),
    ['s1', 's2'],
  )
  assert.equal(active.activeId, 's1')

  const orphan = normalizeWorkingSetsState({ sets: [set('s1', 'One', ['a.ts'])], activeId: 'missing' })
  assert.equal(orphan.activeId, null)

  const many = Array.from({ length: CODE_WORKING_SET_MAX_SETS + 5 }, (_, index) => set(`s${index}`, `Set ${index}`, ['a.ts']))
  assert.equal(normalizeWorkingSetsState({ sets: many }).sets.length, CODE_WORKING_SET_MAX_SETS)

  const longPaths = Array.from({ length: CODE_WORKING_SET_MAX_PATHS_PER_SET + 10 }, (_, index) => `src/f${index}.ts`)
  assert.equal(normalizeWorkingSet(set('s1', 'Long', longPaths)).paths.length, CODE_WORKING_SET_MAX_PATHS_PER_SET)
})

test('upsertWorkingSet adds, replaces and ignores invalid entries', () => {
  const empty = createEmptyWorkingSetsState()
  const added = upsertWorkingSet(empty, set('s1', 'One', ['a.ts']))
  assert.equal(added.sets.length, 1)
  const replaced = upsertWorkingSet(added, set('s1', 'Renamed', ['b.ts']))
  assert.deepEqual(replaced.sets[0], set('s1', 'Renamed', ['b.ts']))
  assert.equal(upsertWorkingSet(added, set('s1', '', ['b.ts'])), added)
  assert.equal(upsertWorkingSet(added, set('s2', 'Empty', [])), added)
})

test('deleteWorkingSet clears activeId when the active set is removed', () => {
  const state = setActiveWorkingSet(upsertWorkingSet(createEmptyWorkingSetsState(), set('s1', 'One', ['a.ts'])), 's1')
  assert.equal(getActiveWorkingSet(state)?.id, 's1')
  const deleted = deleteWorkingSet(state, 's1')
  assert.equal(deleted.sets.length, 0)
  assert.equal(deleted.activeId, null)
  assert.equal(deleteWorkingSet(deleted, 'missing'), deleted)
})

test('renameWorkingSet trims and skips no-op; setActiveWorkingSet rejects unknown ids', () => {
  const state = upsertWorkingSet(createEmptyWorkingSetsState(), set('s1', 'One', ['a.ts']))
  assert.equal(renameWorkingSet(state, 's1', '  '), state)
  assert.equal(renameWorkingSet(state, 's1', 'One'), state)
  assert.equal(renameWorkingSet(state, 's1', '  New name  ').sets[0].name, 'New name')
  assert.equal(setActiveWorkingSet(state, 'missing'), state)
  assert.equal(setActiveWorkingSet(state, null), state)
})

test('replaceWorkingSets preserves activeId only when it still exists', () => {
  const state = setActiveWorkingSet(upsertWorkingSet(createEmptyWorkingSetsState(), set('s1', 'One', ['a.ts'])), 's1')
  const kept = replaceWorkingSets(state, [set('s1', 'One', ['a.ts']), set('s2', 'Two', ['b.ts'])])
  assert.equal(kept.activeId, 's1')
  const dropped = replaceWorkingSets(state, [set('s2', 'Two', ['b.ts'])])
  assert.equal(dropped.activeId, null)
})

test('collectPanelPaths and collectSelectionPaths flatten and dedupe', () => {
  const panels = [
    { id: 'p1', kind: 'file', relativePath: 'src/a.ts' },
    { id: 'p2', kind: 'folder', relativePaths: ['src/dir/', 'src/a.ts', 'README.md'] },
    { id: 't1', kind: 'terminal', processKey: 'proj::float::1' },
    { id: 'p3', kind: 'file', relativePath: 'src\\b.ts' },
  ]
  assert.deepEqual(collectPanelPaths(panels), ['src/a.ts', 'src/dir/', 'README.md', 'src/b.ts'])
  assert.deepEqual(collectSelectionPaths([{ relativePath: 'a.ts' }, { relativePath: 'a.ts' }, { relativePath: 'dir/' }]), ['a.ts', 'dir/'])
  assert.deepEqual(
    collectSelectionPaths([
      { relativePath: 'src/dir', kind: 'directory' },
      { relativePath: 'src/a.ts', kind: 'file' },
    ]),
    ['src/dir/', 'src/a.ts'],
  )
})

test('appendWorkingSetPaths appends, dedupes, caps and reports skipped', () => {
  const base = upsertWorkingSet(createEmptyWorkingSetsState(), set('s1', 'One', ['src/a.ts', 'src/dir/']))
  const appended = appendWorkingSetPaths(base, 's1', ['src/b.ts', 'src\\a.ts', 'src/dir/', 'docs/', '../escape'])
  assert.equal(appended.added, 2)
  assert.equal(appended.skipped, 2)
  assert.deepEqual(appended.state.sets[0].paths, ['src/a.ts', 'src/dir/', 'src/b.ts', 'docs/'])
  assert.equal(base.sets[0].paths.length, 2, '原 state 不被修改')

  assert.equal(appendWorkingSetPaths(base, 'missing', ['x.ts']), null)
  const noop = appendWorkingSetPaths(base, 's1', ['src/a.ts', 'src\\dir\\'])
  assert.equal(noop.added, 0)
  assert.equal(noop.skipped, 2)
  assert.equal(noop.state, base)

  const long = appendWorkingSetPaths(
    upsertWorkingSet(
      createEmptyWorkingSetsState(),
      set(
        's1',
        'One',
        Array.from({ length: CODE_WORKING_SET_MAX_PATHS_PER_SET - 1 }, (_, i) => `f${i}.ts`),
      ),
    ),
    's1',
    ['x.ts', 'y.ts'],
  )
  assert.equal(long.added, 1)
  assert.equal(long.skipped, 1)
  assert.equal(long.state.sets[0].paths.length, CODE_WORKING_SET_MAX_PATHS_PER_SET)
})

test('working-set scope: empty = no filter; files/dirs/ancestors visibility', () => {
  assert.equal(buildWorkingSetScope([]), null)
  assert.equal(buildWorkingSetScope(null), null)

  const scope = buildWorkingSetScope(['src/core/a.ts', 'docs/'])
  assert.ok(scope)
  const file = (relativePath) => ({ relativePath, kind: 'file' })
  const dir = (relativePath) => ({ relativePath, kind: 'directory' })

  // 选中的文件可见；其祖先目录可见（通向选中项）。
  assert.equal(isNodeInWorkingSetScope(scope, file('src/core/a.ts')), true)
  assert.equal(isNodeInWorkingSetScope(scope, dir('src')), true)
  assert.equal(isNodeInWorkingSetScope(scope, dir('src/core')), true)
  // 同级但未被选中的文件不可见。
  assert.equal(isNodeInWorkingSetScope(scope, file('src/core/b.ts')), false)
  assert.equal(isNodeInWorkingSetScope(scope, dir('src/other')), false)
  // 选中目录本身及其子树可见。
  assert.equal(isNodeInWorkingSetScope(scope, dir('docs')), true)
  assert.equal(isNodeInWorkingSetScope(scope, file('docs/guide.md')), true)
  assert.equal(isNodeInWorkingSetScope(scope, file('README.md')), false)
})
