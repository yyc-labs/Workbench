import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { listThreads } = loadTsModule('src/core/electron/main/remote-gateway/router/controllers/agent-controller.ts')

function makeRun(index, updatedAt) {
  return {
    id: `run-${index}`,
    threadId: `thread-${index}`,
    projectId: 'project',
    projectPath: 'C:/project',
    title: `thread-${index}`,
    status: 'success',
    startedAt: updatedAt - 100,
    endedAt: updatedAt,
    changeCount: 0,
  }
}

function depsWith(runs) {
  return {
    loadConfig: () => ({ projects: [] }),
    localAgent: {
      listRuns: async () => runs,
      listArchivedThreads: async () => [],
    },
  }
}

test('thread list pages by updatedAt without dropping or duplicating entries', async () => {
  // 两条同 updatedAt：翻页必须按 id 稳定排序，游标不能把并列项截断。
  const runs = [makeRun(1, 300), makeRun(2, 500), makeRun(3, 500), makeRun(4, 100)]
  const deps = depsWith(runs)

  const first = await listThreads(deps, { limit: 2 })
  assert.equal(first.threads.length, 2)
  assert.equal(first.complete, false)
  assert.ok(first.nextCursor?.id)

  const second = await listThreads(deps, { limit: 2, cursor: first.nextCursor })
  assert.equal(second.threads.length, 2)
  assert.equal(second.complete, true)
  assert.equal(second.nextCursor, null)

  const collected = [...first.threads, ...second.threads]
  assert.equal(collected.length, 4)
  assert.equal(new Set(collected.map((thread) => thread.id)).size, 4)
  assert.deepEqual(
    collected.map((thread) => thread.updatedAt),
    [500, 500, 300, 100],
  )
})

test('thread list defaults to one page and reports completion', async () => {
  const runs = Array.from({ length: 3 }, (_, index) => makeRun(index, 300 - index))
  const page = await listThreads(depsWith(runs), {})
  assert.equal(page.complete, true)
  assert.equal(page.threads.length, 3)
  assert.equal(page.nextCursor, null)
})
