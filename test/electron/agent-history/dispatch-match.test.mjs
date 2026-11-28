import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../../helpers/load-ts-module.mjs'

const mod = loadTsModule('src/core/electron/main/agent-history/dispatch-match.ts')
const rulesMod = loadTsModule('src/core/shared/rules.ts')

const projectPath = 'D:/work/app'
const projectId = rulesMod.projectIdFromPath(projectPath)

function cacheRow(sessionKey, view) {
  return {
    providerId: view.agent ?? 'claude',
    sessionKey,
    updatedAt: '2026-11-28T10:00:00.000Z',
    title: view.title ?? null,
    dataJson: JSON.stringify(view),
    filePath: 'x',
    mtimeMs: 1,
    sizeBytes: 1,
    parserVersion: 1,
    byteOffset: 1,
    prefixHash: null,
    scannedAt: '2026-11-28T10:00:00.000Z',
  }
}

function makeService(rows, overrides = {}) {
  const refreshes = []
  const service = mod.createAgentHistoryDispatchMatchService({
    loadConfig: () => ({ projects: [{ path: projectPath }] }),
    cache: { listByProject: () => rows },
    refresh: async (pid) => {
      refreshes.push(pid)
      if (overrides.throwOnRefresh) throw new Error('scan failed')
      return rows.length
    },
  })
  return { service, refreshes }
}

test('match: cache hit does not trigger a scan', async () => {
  const { service, refreshes } = makeService([cacheRow('other', { sessionKey: 'other', agent: 'claude', title: '闲聊会话' }), cacheRow('target', { sessionKey: 'target', agent: 'codebuddy', title: '[#req-1] 请处理下面这条项目需求' })])
  const result = await service.match({ projectId, dispatchId: 'req-1' })
  assert.deepEqual(result, { ok: true, sessionKey: 'target', agent: 'codebuddy' })
  assert.equal(refreshes.length, 0)
})

test('match: miss refreshes once, then reports NO_MATCH without looping', async () => {
  const { service, refreshes } = makeService([cacheRow('other', { sessionKey: 'other', agent: 'claude', title: '闲聊会话' })])
  const result = await service.match({ projectId, dispatchId: 'req-1' })
  assert.deepEqual(result, { ok: false, reason: 'NO_MATCH' })
  assert.deepEqual([...refreshes], [projectId])
})

test('match: a session indexed only after the refresh still resolves', async () => {
  const rows = []
  const service = mod.createAgentHistoryDispatchMatchService({
    loadConfig: () => ({ projects: [{ path: projectPath }] }),
    cache: { listByProject: () => rows },
    refresh: async () => {
      rows.push(cacheRow('late', { sessionKey: 'late', agent: 'codex', previewMessages: [{ role: 'user', text: '[#hnd-3f9a] 请先完整阅读' }] }))
      return rows.length
    },
  })
  const result = await service.match({ projectId, dispatchId: 'hnd-3f9a' })
  assert.deepEqual(result, { ok: true, sessionKey: 'late', agent: 'codex' })
})

test('match: corrupt rows are skipped instead of hiding readable ones', async () => {
  const broken = { ...cacheRow('broken', { sessionKey: 'broken' }), dataJson: '{not json' }
  const { service } = makeService([broken, cacheRow('good', { sessionKey: 'good', agent: 'claude', title: '[#req-2] 请处理下面这条项目需求' })])
  const result = await service.match({ projectId, dispatchId: 'req-2' })
  assert.deepEqual(result, { ok: true, sessionKey: 'good', agent: 'claude' })
})

test('match: unknown project and malformed record id never scan', async () => {
  const { service, refreshes } = makeService([])
  assert.deepEqual(await service.match({ projectId: 'nope', dispatchId: 'req-1' }), { ok: false, reason: 'PROJECT_NOT_FOUND' })
  assert.deepEqual(await service.match({ projectId, dispatchId: 'a/b' }), { ok: false, reason: 'INVALID_DISPATCH_ID' })
  assert.equal(refreshes.length, 0)
})

test('match: a failing refresh degrades to NO_MATCH', async () => {
  const { service } = makeService([], { throwOnRefresh: true })
  assert.deepEqual(await service.match({ projectId, dispatchId: 'req-1' }), { ok: false, reason: 'NO_MATCH' })
})
