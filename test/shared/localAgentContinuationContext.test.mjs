import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentRunRepository } = loadTsModule('src/core/electron/main/local-agent/run-repository.ts')
const { resolveContinuationContext, buildLegacyContext } = loadTsModule('src/core/electron/main/local-agent/continuation-context.ts')

const PROJECT = 'proj1'
const THREAD = 'thread1'

function summary(id, startedAt, overrides = {}) {
  return {
    id,
    threadId: THREAD,
    projectId: PROJECT,
    projectPath: 'D:/work/demo',
    title: id,
    status: 'success',
    modelId: 'm1',
    modelName: 'Model',
    model: 'model-1',
    step: 1,
    startedAt,
    endedAt: startedAt + 100,
    error: null,
    changeCount: 0,
    commandCount: 0,
    ...overrides,
  }
}

const sys = { role: 'system', content: 'system prompt' }
const user = (content) => ({ role: 'user', content })
const assistant = (content) => ({ role: 'assistant', content })

async function seedRun(repository, { id, startedAt, status = 'success', messages = [], context = null }) {
  await repository.createRun({ summary: summary(id, startedAt, { status }), changes: [] })
  if (messages.length > 0) await repository.saveMessages(PROJECT, id, messages)
  if (context) await repository.saveContext(PROJECT, id, context)
}

test('continuation skips runs that never reached the model, even when a leftover context snapshot exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-continuation-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await seedRun(repository, {
      id: 'run-a',
      startedAt: 1000,
      messages: [
        { id: 'a-u', role: 'user', content: 'A问', at: 1 },
        { id: 'a-a', role: 'assistant', content: 'A答', at: 2 },
      ],
      context: [sys, user('A问'), assistant('A答')],
    })
    // 首次请求就失败：只有用户消息，但旧版本会留下“准备发送”的快照。
    await seedRun(repository, { id: 'run-b', startedAt: 2000, status: 'failed', messages: [{ id: 'b-u', role: 'user', content: 'B失败', at: 3 }], context: [sys, user('A问'), assistant('A答'), user('B失败')] })
    // 用户取消、同样没有模型输出。
    await seedRun(repository, { id: 'run-c', startedAt: 3000, status: 'cancelled', messages: [{ id: 'c-u', role: 'user', content: 'C取消', at: 4 }] })

    const prior = await resolveContinuationContext(repository, PROJECT, THREAD)
    assert.deepEqual(prior, [user('A问'), assistant('A答')])
    assert.ok(!prior.some((message) => message.content.includes('B失败')))
    assert.ok(!prior.some((message) => message.content.includes('C取消')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('continuation uses the newest delivered run, including partial work after a mid-run failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-continuation-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await seedRun(repository, {
      id: 'run-a',
      startedAt: 1000,
      messages: [
        { id: 'a-u', role: 'user', content: 'A问', at: 1 },
        { id: 'a-a', role: 'assistant', content: 'A答', at: 2 },
      ],
      context: [sys, user('A问'), assistant('A答')],
    })
    await seedRun(repository, {
      id: 'run-b',
      startedAt: 2000,
      status: 'failed',
      messages: [
        { id: 'b-u', role: 'user', content: 'B问', at: 3 },
        { id: 'b-a', role: 'assistant', content: 'B半答', at: 4 },
      ],
      context: [sys, user('A问'), assistant('A答'), user('B问'), assistant('B半答')],
    })

    const prior = await resolveContinuationContext(repository, PROJECT, THREAD)
    assert.equal(prior.at(-1)?.content, 'B半答')
    assert.ok(prior.some((message) => message.content === 'B问'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('continuation falls back to legacy messages when no delivered run has a context snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-continuation-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await seedRun(repository, {
      id: 'run-a',
      startedAt: 1000,
      messages: [
        { id: 'a-u', role: 'user', content: 'A问', at: 1 },
        { id: 'a-a', role: 'assistant', content: 'A答', at: 2 },
      ],
    })

    const prior = await resolveContinuationContext(repository, PROJECT, THREAD)
    assert.deepEqual(prior, [user('A问'), assistant('A答')])
    assert.deepEqual(buildLegacyContext([{ id: 't', role: 'tool', content: '', at: 3, tool: { callId: 'c', name: 'read_file', source: 'builtin', status: 'success', summary: 'a.ts' } }]), [{ role: 'assistant', content: '[tool read_file] a.ts' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('continuation returns nothing when no run ever reached the model', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-continuation-'))
  try {
    const repository = createLocalAgentRunRepository(() => join(root, 'local-agent'))
    await seedRun(repository, { id: 'run-a', startedAt: 1000, status: 'failed', messages: [{ id: 'a-u', role: 'user', content: 'A失败', at: 1 }], context: [sys, user('A失败')] })
    await seedRun(repository, { id: 'run-b', startedAt: 2000, status: 'failed', messages: [{ id: 'b-u', role: 'user', content: 'B失败', at: 2 }] })

    const prior = await resolveContinuationContext(repository, PROJECT, THREAD)
    assert.equal(prior, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
