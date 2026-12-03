import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentRunRepository } = loadTsModule('src/core/electron/main/local-agent/run-repository.ts')

function summary() {
  return {
    id: 'run-1',
    threadId: 'run-1',
    projectId: 'p1',
    projectPath: '.',
    title: 't',
    status: 'running',
    modelId: 'm',
    modelName: 'm',
    model: 'm',
    step: 0,
    startedAt: 1,
    endedAt: null,
    error: null,
    changeCount: 0,
    commandCount: 0,
  }
}

test('concurrent saves of the same run never fail on Windows rename races', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-agent-repo-'))
  try {
    const repository = createLocalAgentRunRepository(() => root)
    await repository.createRun({ summary: summary(), changes: [] })
    await repository.appendJournal('p1', 'run-1', 'run.started', { title: 't' })

    const messages = Array.from({ length: 40 }, (_, index) => ({ id: `m-${index}`, role: 'assistant', content: `第 ${index} 步`, at: index }))
    // 并行工具调用的 updateMessage 会并发追加同一个会话的 messages.jsonl。
    await Promise.all(messages.map((message) => repository.saveMessages('p1', 'run-1', [message])))
    await Promise.all(Array.from({ length: 20 }, () => repository.saveRunRecord(summary(), [])))

    const stored = await repository.readMessages('p1', 'run-1')
    assert.equal(stored.length, 40)
    assert.deepEqual(new Set(stored.map((message) => message.id)).size, 40)

    const threadDir = repository.threadDir('p1', 'run-1')
    const entries = await fs.readdir(threadDir)
    assert.deepEqual(
      entries.filter((entry) => entry.includes('.tmp-')),
      [],
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('thread image attachments live in the thread directory so history keeps working', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-agent-repo-'))
  try {
    const repository = createLocalAgentRunRepository(() => root)
    const dataUrl = `data:image/png;base64,${Buffer.from([1, 2, 3, 4]).toString('base64')}`
    const filePath = await repository.saveThreadImageAttachment('p1', 'thread-1', { id: 'img-a', mimeType: 'image/png', dataUrl })

    assert.ok(filePath.startsWith(path.join(repository.threadDir('p1', 'thread-1'), 'attachments')))
    const bytes = await fs.readFile(filePath)
    assert.deepEqual([...bytes], [1, 2, 3, 4])

    // 同一会话再写一张：目录可重复使用，互不覆盖。
    const second = await repository.saveThreadImageAttachment('p1', 'thread-1', { id: 'img-b', mimeType: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${Buffer.from([9]).toString('base64')}` })
    assert.notEqual(second, filePath)
    assert.deepEqual([...(await fs.readFile(second))], [9])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('session history keeps resolving thread image attachments after a restart', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'local-agent-repo-'))
  try {
    const repository = createLocalAgentRunRepository(() => root)
    await repository.createRun({ summary: summary(), changes: [] })
    const filePath = await repository.saveThreadImageAttachment('p1', 'thread-1', { id: 'img-a', mimeType: 'image/png', dataUrl: `data:image/png;base64,${Buffer.from([7, 7, 7]).toString('base64')}` })
    await repository.saveMessages('p1', 'run-1', [{ id: 'user-1', role: 'user', content: '', at: 1, attachments: [{ id: 'img-a', name: 'a.png', mimeType: 'image/png', width: 1, height: 1, path: filePath }] }])

    // 模拟应用重启：新实例从磁盘读回消息，附件路径仍可访问。
    const restarted = createLocalAgentRunRepository(() => root)
    const messages = await restarted.readMessages('p1', 'run-1')
    assert.equal(messages[0].attachments?.[0]?.path, filePath)
    const bytes = await fs.readFile(messages[0].attachments[0].path)
    assert.deepEqual([...bytes], [7, 7, 7])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
