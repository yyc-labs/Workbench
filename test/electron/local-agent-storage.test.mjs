import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentRunRepository } = loadTsModule('src/core/electron/main/local-agent/run-repository.ts')
const { migrateLegacyLocalAgentStorage } = loadTsModule('src/core/electron/main/local-agent/storage-migration.ts')
const { measureLocalAgentStorage } = loadTsModule('src/core/electron/main/local-agent/storage-usage.ts')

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

test('context snapshots are gzipped and pruned to the newest ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-context-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    for (let index = 1; index <= 15; index += 1) {
      const runId = `run${index}`
      await repository.createRun({ summary: buildSummary({ id: runId, threadId: 'thread1', status: 'success' }), changes: [] })
      await repository.saveContext('proj1', runId, [{ role: 'user', content: `ctx-${index}` }])
      // 快盘上连续写入会落在同一毫秒：留出可比较的 mtime，才能验证“只留最近几份”。
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const dir = join(root, 'local-agent', 'threads', 'proj1', 'thread1', 'contexts')
    const names = await readdir(dir)
    assert.equal(
      names.every((name) => name.endsWith('.json.gz')),
      true,
    )
    assert.equal(names.length, 12)
    assert.deepEqual(await repository.readContext('proj1', 'run15'), [{ role: 'user', content: 'ctx-15' }])
    assert.equal(await repository.readContext('proj1', 'run1'), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('legacy uncompressed context stays readable and compaction converts it to gzip', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-context-legacy-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await repository.createRun({ summary: buildSummary({ threadId: 'thread1' }), changes: [] })
    const dir = join(root, 'local-agent', 'threads', 'proj1', 'thread1', 'contexts')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'run1.json'), JSON.stringify([{ role: 'user', content: 'legacy' }]))

    assert.deepEqual(await repository.readContext('proj1', 'run1'), [{ role: 'user', content: 'legacy' }])

    const result = await repository.compactThreadStorage({ minBytes: 1 })
    assert.equal(result.ok, true)
    assert.equal(result.prunedContexts, 1)
    assert.deepEqual(await readdir(dir), ['run1.json.gz'])
    assert.deepEqual(await repository.readContext('proj1', 'run1'), [{ role: 'user', content: 'legacy' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('write backups deduplicate identical content by sha256 and keep legacy files readable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-backup-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await repository.createRun({ summary: buildSummary({ threadId: 'thread1' }), changes: [] })
    const dir = join(root, 'local-agent', 'threads', 'proj1', 'thread1', 'backups')

    await repository.saveBackup('proj1', 'run1', 1, 'a.txt', 'same content')
    await repository.saveBackup('proj1', 'run1', 2, 'a.txt', 'same content')
    await repository.saveBackup('proj1', 'run1', 3, 'a.txt', 'other content')

    // 同一份内容只存一份 blob，指针文件里不再内联正文。
    assert.equal((await readdir(join(dir, 'blobs'))).length, 2)
    const pointer = JSON.parse(await readFile(join(dir, 'run1-1.json'), 'utf8'))
    assert.equal(pointer.content, undefined)
    assert.equal(pointer.path, 'a.txt')
    assert.equal(typeof pointer.sha256, 'string')

    assert.equal((await repository.readBackup('proj1', 'run1', 1))?.content, 'same content')
    assert.equal((await repository.readBackup('proj1', 'run1', 2))?.content, 'same content')
    assert.equal((await repository.readBackup('proj1', 'run1', 3))?.content, 'other content')

    // 旧格式（正文内联）必须继续可读：升级前写下的备份不能丢。
    await writeFile(join(dir, 'run1-9.json'), JSON.stringify({ path: 'legacy.txt', content: 'legacy' }))
    assert.equal((await repository.readBackup('proj1', 'run1', 9))?.content, 'legacy')

    // 压实把旧内联备份就地转成「指针 + 内容仓库」，正文进 blob。
    const compacted = await repository.compactThreadStorage({ minBytes: 1 })
    assert.equal(compacted.convertedBackups, 1)
    const converted = JSON.parse(await readFile(join(dir, 'run1-9.json'), 'utf8'))
    assert.equal(converted.content, undefined)
    assert.equal(converted.path, 'legacy.txt')
    assert.equal(typeof converted.sha256, 'string')
    assert.equal((await repository.readBackup('proj1', 'run1', 9))?.content, 'legacy')
    // same content ×1 + other content ×1 + legacy ×1
    assert.equal((await readdir(join(dir, 'blobs'))).length, 3)

    // 幂等：再压一次没有可转换的。
    assert.equal((await repository.compactThreadStorage({ minBytes: 1 })).convertedBackups, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('compaction rewrites append logs without changing what reads return', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-compact-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await repository.createRun({ summary: buildSummary(), changes: [] })
    const dir = join(root, 'local-agent', 'threads', 'proj1', 'thread1')

    for (let step = 1; step <= 40; step += 1) {
      await repository.saveRunRecord({ ...buildSummary(), status: 'running', step }, [])
      await repository.saveMessages('proj1', 'run1', [message('a1', 'assistant', `chunk-${step}${'x'.repeat(500)}`)])
    }
    const runsLines = (await readFile(join(dir, 'runs.jsonl'), 'utf8')).trim().split('\n').length
    const messageLines = (await readFile(join(dir, 'messages.jsonl'), 'utf8')).trim().split('\n').length
    assert.equal(runsLines, 41)
    assert.equal(messageLines, 40)

    const result = await repository.compactThreadStorage({ minBytes: 1 })
    assert.equal(result.ok, true)
    assert.equal(result.compactedFiles, 2)
    assert.ok(result.bytesAfter < result.bytesBefore)
    assert.equal((await readFile(join(dir, 'runs.jsonl'), 'utf8')).trim().split('\n').length, 1)
    assert.equal((await readFile(join(dir, 'messages.jsonl'), 'utf8')).trim().split('\n').length, 1)

    // 读路径拿到的仍是最后一份 summary 与消息。
    assert.equal((await repository.readRunRecord('proj1', 'run1'))?.summary.step, 40)
    const messages = await repository.readMessages('proj1', 'run1')
    assert.equal(messages.length, 1)
    assert.equal(messages[0].content, `chunk-40${'x'.repeat(500)}`)

    // 幂等：没有重复行时不重写，也不再占用压实锁。
    const again = await repository.compactThreadStorage({ minBytes: 1 })
    assert.equal(again.compactedFiles, 0)
    assert.equal(existsSync(join(dir, '.compact.lock')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('storage usage reports per-category sizes and the one-time migration backup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-usage-'))
  try {
    const dataRoot = join(root, 'local-agent')
    const repository = createLocalAgentRunRepository(() => dataRoot)
    await repository.createRun({ summary: buildSummary({ threadId: 'thread1' }), changes: [] })
    await repository.saveMessages('proj1', 'run1', [message('u1', 'user', 'hello')])
    await repository.saveContext('proj1', 'run1', [{ role: 'user', content: 'ctx' }])
    await repository.saveBackup('proj1', 'run1', 1, 'a.txt', 'content')
    await mkdir(join(root, 'local-agent-backups'), { recursive: true })
    await writeFile(join(root, 'local-agent-backups', 'old.json'), 'legacy-copy')

    const usage = await measureLocalAgentStorage(dataRoot)
    const byKey = new Map(usage.categories.map((item) => [item.key, item]))
    assert.ok((byKey.get('contexts')?.bytes ?? 0) > 0)
    assert.ok((byKey.get('backups')?.bytes ?? 0) > 0)
    assert.ok((byKey.get('logs')?.bytes ?? 0) > 0)
    assert.equal(
      usage.totalBytes,
      usage.categories.reduce((sum, item) => sum + item.bytes, 0),
    )
    assert.equal(usage.migrationBackupPath, join(root, 'local-agent-backups'))
    assert.equal(usage.migrationBackupBytes, 'legacy-copy'.length)
    assert.equal(usage.migrationBackupFiles, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('context retention follows the configured count, and -1 disables pruning', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-retention-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    const dir = join(root, 'local-agent', 'threads', 'proj1', 'thread1', 'contexts')
    const saveRunContext = async (index) => {
      const runId = `run${index}`
      await repository.createRun({ summary: buildSummary({ id: runId, threadId: 'thread1', status: 'success' }), changes: [] })
      await repository.saveContext('proj1', runId, [{ role: 'user', content: `ctx-${index}` }])
      // 快盘上连续写入会落在同一毫秒：留出可比较的 mtime。
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    repository.setContextRetention(2)
    for (let index = 1; index <= 5; index += 1) await saveRunContext(index)
    assert.equal((await readdir(dir)).length, 2)
    assert.deepEqual(await repository.readContext('proj1', 'run5'), [{ role: 'user', content: 'ctx-5' }])

    // -1 = 不限：不再回收任何快照。
    repository.setContextRetention(-1)
    for (let index = 6; index <= 9; index += 1) await saveRunContext(index)
    assert.equal((await readdir(dir)).length, 6)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
