import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stubElectronApp } from '../helpers/electron-app-stub.mjs'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const userDataDir = mkdtempSync(join(tmpdir(), 'workbench-agent-runtime-config-'))
stubElectronApp(userDataDir)
const configModule = loadTsModule('src/core/electron/main/config.ts')

test('custom ACP agents keep explicit ids and reject reserved or broken entries', () => {
  const agents = configModule.normalizeAcpAgents([
    { id: 'qodercn', label: 'Hijack', command: 'evil' },
    { label: 'Qoder CLI CN', command: ' qodercn ', args: ['--acp', ''], env: { FOO: 'bar', BAD: 1 }, defaultModeId: 'auto' },
    { id: 'my-agent', label: 'My Agent', command: 'my-agent', enableV2: true, disabled: true },
    { id: 'my-agent', label: 'Duplicate', command: 'dup' },
    { label: '', command: 'x' },
    { label: 'No command', command: '' },
  ])

  assert.equal(agents.length, 3)
  assert.deepEqual(agents[0], { id: 'qoder-cli-cn', label: 'Qoder CLI CN', command: 'qodercn', args: ['--acp'], env: { FOO: 'bar' }, defaultModeId: 'auto' })
  assert.deepEqual(agents[1], { id: 'my-agent', label: 'My Agent', command: 'my-agent', enableV2: true, disabled: true })
  assert.equal(agents[2].id, 'my-agent-2')
})

test('partial agentRuntime updates keep the fields they do not mention', () => {
  const base = configModule.normalizeAgentRuntimeConfig({
    acpConcurrency: 6,
    acpAgents: [{ id: 'a1', label: 'A1', command: 'a1' }],
  })
  const kept = configModule.normalizeAgentRuntimeConfig({ acpConcurrency: 3 }, base)
  assert.equal(kept.acpConcurrency, 3)
  assert.deepEqual(
    kept.acpAgents?.map((agent) => agent.id),
    ['a1'],
  )

  const cleared = configModule.normalizeAgentRuntimeConfig({ acpAgents: [] }, base)
  assert.equal(cleared.acpConcurrency, 6)
  assert.equal(cleared.acpAgents, undefined)
})

test('updateConfig merges agentRuntime partials instead of resetting concurrency', async () => {
  await configModule.updateConfig({ agentRuntime: { acpConcurrency: 5, acpAgents: [{ id: 'x', label: 'X', command: 'x' }] } })
  const updated = await configModule.updateConfig({ agentRuntime: { acpAgents: [] } })
  assert.equal(updated.agentRuntime?.acpConcurrency, 5)
  assert.equal(updated.agentRuntime?.acpAgents, undefined)

  const restored = await configModule.updateConfig({ agentRuntime: { acpAgents: [{ id: 'y', label: 'Y', command: 'y' }] } })
  assert.equal(restored.agentRuntime?.acpConcurrency, 5)
  assert.deepEqual(
    restored.agentRuntime?.acpAgents?.map((agent) => agent.id),
    ['y'],
  )
})

test('agentRuntime 保留 ACP 通信日志开关：默认关闭，局部更新沿用，显式 false 关闭', () => {
  const on = configModule.normalizeAgentRuntimeConfig({ acpTraceLog: true, acpConcurrency: 4 })
  assert.equal(on.acpTraceLog, true)
  // 局部更新没带该字段时沿用当前值（保存自定义 Agent 不会把开关关掉）。
  const kept = configModule.normalizeAgentRuntimeConfig({ acpConcurrency: 6 }, on)
  assert.equal(kept.acpTraceLog, true)
  // 显式 false 关闭：不输出该字段，等价于默认关闭。
  const off = configModule.normalizeAgentRuntimeConfig({ acpTraceLog: false }, on)
  assert.equal(off.acpTraceLog, undefined)
  // 完全没带时默认关闭。
  assert.equal(configModule.normalizeAgentRuntimeConfig({ acpConcurrency: 4 }).acpTraceLog, undefined)
})
