import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { SessionQueueStore } = loadTsModule('src/core/electron/main/agent-runtime/sessions/queue-store.ts')
const { sessionStoragePath } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-queue-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('save/flush: 写入 queue.json 并带回 Prompt 正文', async () => {
  await withRoot(async (root) => {
    const store = new SessionQueueStore({ rootDir: root, debounceMs: 60_000 })
    store.save(ref, [
      {
        operationId: 'op-1',
        messageRef: 'm-1',
        enqueuedAt: 10,
        state: 'sending',
        prompt: { text: '第一条', operationId: 'op-1' },
      },
      { operationId: 'op-2', messageRef: 'm-2', enqueuedAt: 20, state: 'queued' },
    ])
    await store.flush(ref)

    const file = join(root, sessionStoragePath(ref), 'queue.json')
    const payload = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(payload.version, 1)
    assert.equal(payload.sessionRef.sessionId, 'sess-1')
    assert.deepEqual(
      payload.turns.map((turn) => turn.state),
      ['sending', 'queued'],
    )

    const loaded = await store.loadAll()
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].turns[0].prompt.text, '第一条')

    await store.close()
  })
})

test('空队列删除文件，避免启动误恢复', async () => {
  await withRoot(async (root) => {
    const store = new SessionQueueStore({ rootDir: root, debounceMs: 0 })
    store.save(ref, [{ operationId: 'op-1', messageRef: 'm-1', enqueuedAt: 1, state: 'queued' }])
    await store.flush(ref)
    const file = join(root, sessionStoragePath(ref), 'queue.json')
    await stat(file)

    store.save(ref, [])
    await store.flush(ref)
    await assert.rejects(() => stat(file))
    assert.deepEqual(await store.loadAll(), [])
    await store.close()
  })
})

test('loadAll: 损坏或非法文件跳过，不影响其它会话', async () => {
  await withRoot(async (root) => {
    const valid = new SessionQueueStore({ rootDir: root, debounceMs: 0 })
    valid.save(ref, [{ operationId: 'op-1', messageRef: 'm-1', enqueuedAt: 1, state: 'queued' }])
    await valid.flush(ref)
    await valid.close()

    const brokenDir = join(root, 'qodercn', 'proj-1', 'broken-session')
    await mkdir(brokenDir, { recursive: true })
    await writeFile(join(brokenDir, 'queue.json'), '{not json', 'utf8')
    const illegalDir = join(root, 'qodercn', 'proj-1', 'illegal-session')
    await mkdir(illegalDir, { recursive: true })
    await writeFile(join(illegalDir, 'queue.json'), JSON.stringify({ version: 99, turns: [] }), 'utf8')

    const store = new SessionQueueStore({ rootDir: root })
    const loaded = await store.loadAll()
    assert.equal(loaded.length, 1)
    assert.equal(loaded[0].turns[0].operationId, 'op-1')
  })
})
