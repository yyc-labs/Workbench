import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentRunRepository } = loadTsModule('src/core/electron/main/local-agent/run-repository.ts')
const { migrateLegacyLocalAgentStorage } = loadTsModule('src/core/electron/main/local-agent/storage-migration.ts')

function buildSummary(overrides = {}) {
  return {
    id: 'run1',
    threadId: 'thread1',
    projectId: 'proj1',
    projectPath: 'D:/work/demo',
    title: 'demo',
    status: 'queued',
    modelId: 'm1',
    modelName: 'Model',
    model: 'model-1',
    step: 0,
    startedAt: 1000,
    endedAt: null,
    error: null,
    changeCount: 0,
    commandCount: 0,
    ...overrides,
  }
}

function message(id, role, content, extra = {}) {
  return { id, role, content, at: 2000, ...extra }
}

test('thread storage appends messages, journal, changes and reads back the same contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-storage-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    const summary = buildSummary()
    await repository.createRun({ summary, changes: [] })

    const user = message('u1', 'user', 'hello')
    const assistant = message('a1', 'assistant', 'working')
    await repository.saveMessages('proj1', 'run1', [user, assistant])
    await repository.saveMessages('proj1', 'run1', [user, { ...assistant, content: 'done' }])

    const messages = await repository.readMessages('proj1', 'run1')
    assert.deepEqual(
      messages.map((item) => [item.id, item.content]),
      [
        ['u1', 'hello'],
        ['a1', 'done'],
      ],
    )

    const first = await repository.appendJournal('proj1', 'run1', 'run.started', { model: 'model-1' })
    const second = await repository.appendJournal('proj1', 'run1', 'run.finished')
    assert.equal(first.seq, 1)
    assert.equal(second.seq, 2)

    await repository.appendRunChange('proj1', 'run1', { seq: 1, path: 'a.txt', kind: 'create', beforeSha: '', afterSha: 'sha', added: 1, removed: 0, at: 3000 })
    await repository.saveRunRecord({ ...summary, status: 'success', endedAt: 4000, changeCount: 1 }, [])

    const record = await repository.readRunRecord('proj1', 'run1')
    assert.equal(record?.summary.status, 'success')
    assert.equal(record?.changes.length, 1)

    const journal = await repository.readJournal('proj1', 'run1')
    assert.deepEqual(
      journal.map((entry) => [entry.seq, entry.type]),
      [
        [1, 'run.started'],
        [2, 'run.finished'],
      ],
    )

    await repository.saveContext('proj1', 'run1', [{ role: 'user', content: 'ctx' }])
    assert.equal((await repository.readContext('proj1', 'run1'))?.length, 1)

    await repository.saveBackup('proj1', 'run1', 1, 'a.txt', 'content')
    assert.equal((await repository.readBackup('proj1', 'run1', 1))?.content, 'content')

    await repository.saveQueuedRequest('proj1', 'run1', { request: { runId: 'run1' }, position: 1, createdAt: 1 })
    assert.equal((await repository.readQueuedRequest('proj1', 'run1'))?.position, 1)

    const runs = await repository.listRuns('proj1')
    assert.equal(runs.length, 1)
    assert.equal(runs[0].id, 'run1')

    const thread = await repository.getThread('proj1', 'thread1')
    assert.equal(thread.length, 1)
    assert.equal(thread[0].messages.length, 2)
    assert.equal(thread[0].journal.length, 2)

    // 新布局下不再产生 runs/<project>/<runId> 目录。
    assert.equal(existsSync(join(root, 'local-agent', 'runs')), false)
    assert.equal(existsSync(join(root, 'local-agent', 'threads', 'proj1', 'thread1', 'messages.jsonl')), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('legacy per-run layout migrates into one thread append log', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-migrate-'))
  try {
    const legacyRunDir = join(root, 'local-agent', 'runs', 'proj1', 'run1')
    const legacyAttachments = join(legacyRunDir, 'attachments')
    await mkdir(join(legacyRunDir, 'backups'), { recursive: true })
    await mkdir(legacyAttachments, { recursive: true })
    const legacyImagePath = join(legacyAttachments, 'img.png')
    await writeFile(legacyImagePath, 'png-bytes')

    const legacySummary = buildSummary({ threadId: undefined, status: 'success', endedAt: 4000, changeCount: 1 })
    delete legacySummary.threadId
    const legacyChange = { seq: 1, path: 'a.txt', kind: 'create', beforeSha: '', afterSha: 'sha', added: 1, removed: 0, at: 3000 }
    await writeFile(join(legacyRunDir, 'run.json'), JSON.stringify({ summary: legacySummary, changes: [legacyChange] }))
    await writeFile(join(legacyRunDir, 'messages.json'), JSON.stringify([message('u1', 'user', 'hi', { attachments: [{ id: 'img1', name: 'img.png', mimeType: 'image/png', width: 1, height: 1, path: legacyImagePath }] })]))
    await writeFile(join(legacyRunDir, 'events.jsonl'), `${JSON.stringify({ seq: 1, ts: 111, type: 'run.started' })}\n${JSON.stringify({ seq: 2, ts: 222, type: 'run.finished' })}\n`)
    await writeFile(join(legacyRunDir, 'context.json'), JSON.stringify([{ role: 'user', content: 'hi', images: [{ path: legacyImagePath, mimeType: 'image/png' }] }]))
    await writeFile(join(legacyRunDir, 'backups', '1.json'), JSON.stringify({ path: 'a.txt', content: 'old' }))
    await writeFile(join(legacyRunDir, 'queued-request.json'), JSON.stringify({ request: { runId: 'run1' }, position: 1, createdAt: 1 }))

    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await migrateLegacyLocalAgentStorage(repository)

    assert.equal(existsSync(legacyRunDir), false)
    assert.equal(existsSync(join(root, 'local-agent', 'runs')), false)

    const threadDir = join(root, 'local-agent', 'threads', 'proj1', 'run1')
    const newImagePath = join(threadDir, 'attachments', 'run1-img.png')
    assert.equal(existsSync(newImagePath), true)

    const record = await repository.readRunRecord('proj1', 'run1')
    assert.equal(record?.summary.threadId, 'run1')
    assert.equal(record?.changes.length, 1)

    const messages = await repository.readMessages('proj1', 'run1')
    assert.equal(messages.length, 1)
    assert.equal(messages[0].attachments[0].path, newImagePath)

    const journal = await repository.readJournal('proj1', 'run1')
    assert.deepEqual(
      journal.map((entry) => [entry.seq, entry.ts, entry.type]),
      [
        [1, 111, 'run.started'],
        [2, 222, 'run.finished'],
      ],
    )

    const context = await repository.readContext('proj1', 'run1')
    assert.equal(context[0].images[0].path, newImagePath)
    assert.equal((await repository.readBackup('proj1', 'run1', 1))?.content, 'old')
    assert.equal((await repository.readQueuedRequest('proj1', 'run1'))?.position, 1)

    const thread = await repository.getThread('proj1', 'run1')
    assert.equal(thread.length, 1)
    assert.equal(thread[0].messages.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('diagnostics append to the thread file and stay scoped to their run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-diagnostics-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await repository.createRun({ summary: buildSummary(), changes: [] })
    await repository.createRun({ summary: buildSummary({ id: 'run2' }), changes: [] })

    await repository.appendDiagnostic('proj1', 'run1', {
      kind: 'tool-failed',
      severity: 'error',
      message: 'path is required',
      projectPath: 'D:/work/demo',
      step: 3,
      tool: 'write_file',
      callId: 'call-1',
      code: 'INVALID_ARGS',
      args: { content: 'body', mode: 'overwrite' },
    })
    await repository.appendDiagnostic('proj1', 'run1', { kind: 'run-failed', severity: 'error', message: 'boom' })
    await repository.appendDiagnostic('proj1', 'run2', { kind: 'model-retry', severity: 'warn', message: 'retry 1/2' })
    // 找不到 run 的收录直接丢弃，不制造孤儿会话目录。
    await repository.appendDiagnostic('proj1', 'missing-run', { kind: 'tool-failed', severity: 'error', message: 'ignored' })

    const run1 = await repository.readDiagnostics('proj1', 'run1')
    const run2 = await repository.readDiagnostics('proj1', 'run2')
    assert.equal(run1.length, 2)
    assert.equal(run2.length, 1)
    assert.equal(run1[0].runId, 'run1')
    assert.equal(run1[0].threadId, 'thread1')
    assert.equal(run1[0].kind, 'tool-failed')
    assert.deepEqual(run1[0].args, { content: 'body', mode: 'overwrite' })
    assert.equal(typeof run1[0].at, 'number')
    assert.equal(existsSync(join(root, 'local-agent', 'threads', 'proj1', 'thread1', 'diagnostics.jsonl')), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
