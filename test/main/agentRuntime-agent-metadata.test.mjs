import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentRuntimeService } = loadTsModule('src/core/electron/main/agent-runtime/agent-runtime-service.ts')
const { SessionMetaStore } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-meta-store.ts')
const { conservativeCapabilities } = loadTsModule('src/core/shared/agentRuntime/capabilities.ts')

function makeMeta(overrides = {}) {
  return {
    ref: { agentId: 'custom', connectionId: 'c1', projectId: 'p1', sessionId: 's1' },
    title: '历史会话',
    state: 'active',
    connection: 'ready',
    auth: 'unknown',
    turn: { status: 'idle' },
    capabilities: conservativeCapabilities('acp'),
    createdAt: 1,
    updatedAt: 2,
    children: [],
    ...overrides,
  }
}

test('listAgents reuses persisted session schema and preferences without opening a session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-metadata-'))
  const eventsRootDir = join(root, 'sessions')
  const store = new SessionMetaStore({ rootDir: eventsRootDir })
  store.save(
    makeMeta({
      availableModes: [{ id: 'auto', name: 'Auto' }],
      availableModels: [{ id: 'hy4flash-free', name: 'Hy4 flash' }],
      mode: 'auto',
      model: 'hy4flash-free',
    }),
    { immediate: true },
  )
  await store.flush()
  const service = new AgentRuntimeService({
    eventsRootDir,
    getEnv: () => ({ kind: 'windows' }),
    getProjectPath: () => null,
    listProjectPaths: () => [],
    emit: () => undefined,
    acpDescriptors: [{ agentId: 'custom', label: 'Custom', protocol: 'acp', command: 'definitely-missing-acp-agent' }],
    eventFlushIntervalMs: 0,
    now: () => 100,
  })
  try {
    await service.setAgentPreference('custom', { modeId: 'auto', modelId: 'hy4flash-free' })
    const info = (await service.listAgents()).find((agent) => agent.agentId === 'custom')
    assert.ok(info)
    assert.deepEqual(info.cachedSession?.availableModes, [{ id: 'auto', name: 'Auto' }])
    assert.deepEqual(info.cachedSession?.availableModels, [{ id: 'hy4flash-free', name: 'Hy4 flash' }])
    assert.equal(info.preferredMode, 'auto')
    assert.equal(info.preferredModel, 'hy4flash-free')
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
