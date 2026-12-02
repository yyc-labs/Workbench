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
    maxSteps: 10,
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
    // 并行工具调用的 updateMessage 会并发落盘同一个 messages.json。
    await Promise.all(messages.map((message) => repository.saveMessages('p1', 'run-1', [message])))
    await Promise.all(Array.from({ length: 20 }, () => repository.saveRunRecord(summary(), [])))

    const stored = await repository.readMessages('p1', 'run-1')
    assert.equal(stored.length, 1)
    assert.equal(stored[0].role, 'assistant')
    assert.ok(stored[0].id.startsWith('m-'))

    const runDir = repository.runDir('p1', 'run-1')
    const entries = await fs.readdir(runDir)
    assert.deepEqual(
      entries.filter((entry) => entry.includes('.tmp-')),
      [],
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
