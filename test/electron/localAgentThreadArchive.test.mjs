import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentRunRepository } = loadTsModule('src/core/electron/main/local-agent/run-repository.ts')

const PROJECT_ID = 'proj-1'
const THREAD_ID = 'thread-1'

/** 最小可用的会话目录：一条 run 摘要即可让「归档/恢复」找到这个会话。 */
function makeRepository() {
  const root = fs.mkdtempSync(path.join(os.homedir(), 'agent-archive-'))
  const threadDir = path.join(root, 'threads', PROJECT_ID, THREAD_ID)
  fs.mkdirSync(threadDir, { recursive: true })
  const summary = {
    id: 'run-1',
    threadId: THREAD_ID,
    projectId: PROJECT_ID,
    projectPath: '/work/proj',
    title: '归档测试会话',
    status: 'success',
    modelId: 'm',
    modelName: 'model',
    model: 'model',
    step: 1,
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_001_000,
    error: null,
    changeCount: 0,
    commandCount: 0,
  }
  fs.writeFileSync(path.join(threadDir, 'runs.jsonl'), `${JSON.stringify({ runId: summary.id, summary })}\n`)
  return {
    root,
    repository: createLocalAgentRunRepository(() => root),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}

test('归档会话写入项目级索引，恢复后索引清空', async () => {
  const { root, repository, cleanup } = makeRepository()
  try {
    assert.deepEqual(await repository.listArchivedThreads(), [])

    await repository.setThreadArchived(PROJECT_ID, THREAD_ID, true, { title: '归档测试会话', projectPath: '/work/proj' })
    const archived = await repository.listArchivedThreads()
    assert.equal(archived.length, 1)
    assert.equal(archived[0].projectId, PROJECT_ID)
    assert.equal(archived[0].threadId, THREAD_ID)
    assert.equal(archived[0].title, '归档测试会话')
    assert.equal(archived[0].projectPath, '/work/proj')
    assert.ok(archived[0].archivedAt > 0)

    // 索引落在项目目录下，会话正文目录不动。
    assert.equal(fs.existsSync(path.join(root, 'threads', PROJECT_ID, 'archived-threads.json')), true)
    assert.equal(fs.existsSync(path.join(root, 'threads', PROJECT_ID, THREAD_ID, 'runs.jsonl')), true)

    await repository.setThreadArchived(PROJECT_ID, THREAD_ID, false)
    assert.deepEqual(await repository.listArchivedThreads(), [])
    // 恢复只改可见性：会话本身还在。
    assert.equal((await repository.listRuns(PROJECT_ID)).length, 1)
  } finally {
    cleanup()
  }
})

test('重复归档保留首次时间，归档不影响其它会话', async () => {
  const { repository, cleanup } = makeRepository()
  try {
    await repository.setThreadArchived(PROJECT_ID, THREAD_ID, true, { title: 'A' })
    const first = (await repository.listArchivedThreads())[0].archivedAt
    await repository.setThreadArchived(PROJECT_ID, THREAD_ID, true, { title: 'A' })
    assert.equal((await repository.listArchivedThreads())[0].archivedAt, first)
    assert.equal((await repository.listArchivedThreads()).length, 1)

    // 不存在的会话取消归档是空操作。
    await repository.setThreadArchived(PROJECT_ID, 'thread-missing', false)
    assert.equal((await repository.listArchivedThreads()).length, 1)
  } finally {
    cleanup()
  }
})
