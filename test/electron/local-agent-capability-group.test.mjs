import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { capabilityGroupKey, capabilityGroupToolSurface, resolveCapabilityGroup } = loadTsModule('src/core/electron/main/local-agent/capability-group.ts')

test('capability group key is stable and distinguishes every capability input', () => {
  const base = resolveCapabilityGroup({ shellLabel: 'pwsh', supportsVision: true, browserEnabled: true })
  assert.equal(capabilityGroupKey(base), capabilityGroupKey(resolveCapabilityGroup({ shellLabel: 'pwsh', supportsVision: true, browserEnabled: true })))
  assert.notEqual(capabilityGroupKey(base), capabilityGroupKey(resolveCapabilityGroup({ shellLabel: 'bash (WSL)', supportsVision: true, browserEnabled: true })))
  assert.notEqual(capabilityGroupKey(base), capabilityGroupKey(resolveCapabilityGroup({ shellLabel: 'pwsh', supportsVision: false, browserEnabled: true })))
  assert.notEqual(capabilityGroupKey(base), capabilityGroupKey(resolveCapabilityGroup({ shellLabel: 'pwsh', supportsVision: true, browserEnabled: false })))
  assert.notEqual(capabilityGroupKey(base), capabilityGroupKey(resolveCapabilityGroup({ shellLabel: 'pwsh', supportsVision: true, browserEnabled: true, promptRevision: 99 })))
})

test('tool surface is byte-stable inside a group and filtered by capability', () => {
  const full = capabilityGroupToolSurface({ supportsVision: true, browserEnabled: true })
  assert.equal(full, capabilityGroupToolSurface({ supportsVision: true, browserEnabled: true }))
  assert.equal(full.json, JSON.stringify(full.definitions))
  const names = full.definitions.map((definition) => definition.function.name)
  assert.ok(names.includes('read_image'))
  assert.ok(names.includes('browser_navigate'))

  const textOnly = capabilityGroupToolSurface({ supportsVision: false, browserEnabled: true })
  assert.ok(!textOnly.definitions.some((definition) => definition.function.name === 'read_image'))
  assert.ok(!textOnly.definitions.some((definition) => definition.function.name === 'browser_screenshot'))
  assert.notEqual(textOnly.hash, full.hash)

  const noBrowser = capabilityGroupToolSurface({ supportsVision: true, browserEnabled: false })
  assert.ok(!noBrowser.definitions.some((definition) => definition.function.name.startsWith('browser_')))
  assert.notEqual(noBrowser.hash, full.hash)
})

test('shell and prompt revision do not change the tool surface', () => {
  const native = capabilityGroupToolSurface(resolveCapabilityGroup({ shellLabel: 'pwsh', supportsVision: true, browserEnabled: false }))
  const wsl = capabilityGroupToolSurface(resolveCapabilityGroup({ shellLabel: 'bash (WSL)', supportsVision: true, browserEnabled: false }))
  assert.equal(native.hash, wsl.hash)
})

test('run_subagent is part of the surface only while depth allows it', () => {
  const group = { supportsVision: true, browserEnabled: false }
  const withSubagent = capabilityGroupToolSurface(group, true)
  const withoutSubagent = capabilityGroupToolSurface(group, false)
  assert.ok(withSubagent.definitions.some((definition) => definition.function.name === 'run_subagent'))
  assert.ok(!withoutSubagent.definitions.some((definition) => definition.function.name === 'run_subagent'))
  assert.notEqual(withSubagent.hash, withoutSubagent.hash)
})

test('ask_user can be filtered out of a surface when a caller really wants it', () => {
  const group = { supportsVision: true, browserEnabled: false }
  const withAskUser = capabilityGroupToolSurface(group, true, true)
  const withoutAskUser = capabilityGroupToolSurface(group, true, false)
  assert.ok(withAskUser.definitions.some((definition) => definition.function.name === 'ask_user'))
  assert.ok(!withoutAskUser.definitions.some((definition) => definition.function.name === 'ask_user'))
  assert.notEqual(withAskUser.hash, withoutAskUser.hash)
})

test('run task tool mode participates in the tool surface and its cache key', () => {
  const group = { supportsVision: false, browserEnabled: false }
  const merged = capabilityGroupToolSurface(group, true, true, true, 'merged')
  const split = capabilityGroupToolSurface(group, true, true, true, 'split')
  assert.ok(merged.definitions.some((definition) => definition.function.name === 'app_manage_run_task'))
  assert.ok(!merged.definitions.some((definition) => definition.function.name === 'app_list_run_tasks'))
  assert.ok(split.definitions.some((definition) => definition.function.name === 'app_list_run_tasks'))
  assert.ok(!split.definitions.some((definition) => definition.function.name === 'app_manage_run_task'))
  assert.notEqual(merged.hash, split.hash)
  // 缓存按模式区分：同模式返回同一对象保证逐字节复用。
  assert.equal(merged, capabilityGroupToolSurface(group, true, true, true, 'merged'))
})

test('sub-agents drop main-agent-only tools only once their prefix is reinjected', () => {
  const group = { supportsVision: true, browserEnabled: false }
  const parent = capabilityGroupToolSurface(group, true)
  // 子代理刻意沿用与父代理相同的工具面（ask_user 靠执行层拒绝），前缀才能逐字节一致。
  const reusedChild = capabilityGroupToolSurface(group, true)
  const reinjectedChild = capabilityGroupToolSurface(group, true, true, false)
  assert.equal(reusedChild.hash, parent.hash)
  assert.ok(reusedChild.definitions.some((definition) => definition.function.name === 'ask_user'))
  assert.ok(parent.definitions.some((definition) => definition.function.name === 'app_set_thread_title'))
  // 前缀可复用：工具面不动，只靠执行层拒绝。
  assert.ok(reusedChild.definitions.some((definition) => definition.function.name === 'app_set_thread_title'))
  // 前缀本来就要重新注入：连定义一起摘掉，但 ask_user 不动。
  assert.ok(!reinjectedChild.definitions.some((definition) => definition.function.name === 'app_set_thread_title'))
  assert.ok(reinjectedChild.definitions.some((definition) => definition.function.name === 'ask_user'))
  assert.notEqual(reusedChild.hash, reinjectedChild.hash)
})
