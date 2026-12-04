import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { selectCheckpointNoticeRuns, selectUndoNoticeRuns } = loadTsModule('src/core/electron/main/local-agent/continuation-context.ts')

function run(id, status, startedAt, undoneAt) {
  return { id, status, startedAt, endedAt: startedAt + 10, undoneAt }
}

test('only undo events after the latest delivered run are reported', () => {
  const runs = [run('new', 'success', 300), run('undone-late', 'undone', 100, 350), run('undone-early', 'undone', 50, 200)]
  assert.deepEqual(
    selectUndoNoticeRuns(runs, 300).map((item) => item.id),
    ['undone-late'],
  )
})

test('an undo of the latest delivered run itself is reported', () => {
  const latest = run('r1', 'undone', 100, 150)
  assert.deepEqual(
    selectUndoNoticeRuns([latest], 100).map((item) => item.id),
    ['r1'],
  )
})

test('non-undone runs are ignored and missing undoAt falls back to endedAt', () => {
  const runs = [
    { id: 'failed', status: 'failed', startedAt: 100, endedAt: 400, undoneAt: null },
    { id: 'legacy', status: 'undone', startedAt: 100, endedAt: 350 },
  ]
  assert.deepEqual(
    selectUndoNoticeRuns(runs, 200).map((item) => item.id),
    ['legacy'],
  )
})

test('only checkpoint restores after the latest delivered run are reported', () => {
  const runs = [
    { id: 'later', startedAt: 100, checkpointRestoredAt: 350 },
    { id: 'earlier', startedAt: 100, checkpointRestoredAt: 200 },
    { id: 'never', startedAt: 100 },
  ]
  assert.deepEqual(
    selectCheckpointNoticeRuns(runs, 300).map((item) => item.id),
    ['later'],
  )
})
