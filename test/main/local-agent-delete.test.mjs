import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentRunRepository } = loadTsModule('src/core/electron/main/local-agent/run-repository.ts')

function summaryOf(projectId, threadId, runId, startedAt) {
  return {
    id: runId,
    threadId,
    projectId,
    projectPath: `D:/projects/${projectId}`,
    title: 'Thread',
    modelId: 'model',
    modelName: 'Model',
    model: 'provider/model',
    status: 'success',
    step: 1,
    startedAt,
    endedAt: startedAt + 10,
    changeCount: 0,
    error: null,
    contextTokens: null,
  }
}

test('deleting one run keeps the thread, other runs and archive entry intact', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workbench-agent-delete-'))
  try {
    const repository = createLocalAgentRunRepository(() => root)
    const projectId = 'p1'
    const threadId = 't1'
    const run1 = summaryOf(projectId, threadId, 'run-1', 1_000)
    const run2 = summaryOf(projectId, threadId, 'run-2', 2_000)
    await repository.createRun({ summary: run1, changes: [] })
    await repository.createRun({ summary: run2, changes: [] })
    await repository.saveMessages(projectId, 'run-1', [{ id: 'm1', role: 'assistant', content: 'hello', createdAt: 1, updatedAt: 1 }])
    await repository.saveMessages(projectId, 'run-2', [{ id: 'm2', role: 'assistant', content: 'world', createdAt: 2, updatedAt: 2 }])
    await repository.appendJournal(projectId, 'run-1', 'tool.result', { ok: true })
    await repository.saveContext(projectId, 'run-1', [{ role: 'user', content: 'ctx' }])
    await repository.saveBackup(projectId, 'run-1', 1, 'src/a.ts', 'original content')
    await repository.saveQueuedRequest(projectId, 'run-1', { request: { projectId, threadId }, position: 0, createdAt: 1 })
    await repository.setThreadArchived(projectId, threadId, true, { title: 'Thread', projectPath: 'D:/projects/p1' })

    const blobSha = createHash('sha256').update('original content', 'utf8').digest('hex')
    const threadDir = repository.threadDir(projectId, threadId)
    const blobPath = join(threadDir, 'backups', 'blobs', `${blobSha}.gz`)
    assert.equal(existsSync(blobPath), true)

    const deleted = await repository.deleteRun(projectId, 'run-1')
    assert.equal(deleted.remainingRuns, 1)
    assert.deepEqual(await repository.readMessages(projectId, 'run-1'), [])
    assert.deepEqual(
      (await repository.readMessages(projectId, 'run-2')).map((message) => message.id),
      ['m2'],
    )
    assert.equal(existsSync(join(threadDir, 'contexts', 'run-1.json.gz')), false)
    assert.equal(existsSync(join(threadDir, 'backups', 'run-1-1.json')), false)
    assert.equal(existsSync(join(threadDir, 'queue', 'run-1.json')), false)
    // 备份内容仓库只回收无人引用的 blob：内容仓库里不再有这份内容。
    assert.equal(existsSync(blobPath), false)
    assert.equal((await repository.listArchivedThreads(projectId)).length, 1, 'thread still archived')
    assert.equal((await repository.listRuns(projectId)).length, 1)

    await repository.deleteThread(projectId, threadId)
    assert.equal(existsSync(threadDir), false)
    assert.deepEqual(await repository.listRuns(projectId), [])
    assert.deepEqual(await repository.listArchivedThreads(projectId), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('deleting the last run leaves an empty thread that can be removed as a whole', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workbench-agent-delete-'))
  try {
    const repository = createLocalAgentRunRepository(() => root)
    const projectId = 'p1'
    const threadId = 't1'
    await repository.createRun({ summary: summaryOf(projectId, threadId, 'run-1', 1_000), changes: [] })
    const deleted = await repository.deleteRun(projectId, 'run-1')
    assert.equal(deleted.remainingRuns, 0)
    assert.deepEqual(await repository.listRuns(projectId), [])
    assert.equal(await repository.deleteThread(projectId, threadId), true)
    assert.equal(await repository.deleteThread(projectId, threadId), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
