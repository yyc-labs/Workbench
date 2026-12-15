import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { mapAcpCapabilities, applyCapabilityPolicy, buildAcpClientCapabilities } = loadTsModule('src/core/electron/main/agent-runtime/connection/acp/acp-capabilities.ts')

test('mapAcpCapabilities: v1 只放开显式声明，steer / 子会话保持保守', () => {
  const capabilities = mapAcpCapabilities('v1', {
    loadSession: true,
    sessionCapabilities: { list: true, modes: true, configOptions: true },
    authMethods: [{ id: 'terminal-login', name: 'Terminal' }],
  })
  assert.equal(capabilities.history.load, true)
  assert.equal(capabilities.history.list, true)
  assert.equal(capabilities.actions.cancel, true)
  assert.equal(capabilities.actions.steer, false)
  assert.equal(capabilities.interactions.modes, true)
  assert.equal(capabilities.interactions.configOptions, true)
  assert.equal(capabilities.interactions.elicitation, false)
  assert.equal(capabilities.interactions.plan, false)
  assert.equal(capabilities.subagents.visible, false)
  assert.equal(capabilities.authentication.terminal, true)
  assert.equal(capabilities.authentication.browser, false)
})

test('mapAcpCapabilities: v2 默认 elicitation / plan / 子会话', () => {
  const capabilities = mapAcpCapabilities('v2', { authMethods: [{ id: 'browser-oauth' }] })
  assert.equal(capabilities.protocolVersion, 'v2')
  assert.equal(capabilities.interactions.elicitation, true)
  assert.equal(capabilities.interactions.plan, true)
  assert.equal(capabilities.subagents.visible, true)
  assert.equal(capabilities.authentication.browser, true)
  assert.equal(capabilities.authentication.terminal, false)
})

test('mapAcpCapabilities: title 能力映射为 rename（session/set_title），兼容早期 rename 草案名', () => {
  assert.equal(mapAcpCapabilities('v1', { sessionCapabilities: { title: {} } }).actions.rename, true)
  assert.equal(mapAcpCapabilities('v1', { sessionCapabilities: { rename: true } }).actions.rename, true)
  assert.equal(mapAcpCapabilities('v1', {}).actions.rename, false)
})

test('mapAcpCapabilities: mcpCapabilities 只认显式声明', () => {
  assert.deepEqual(mapAcpCapabilities('v1', { mcpCapabilities: { http: true, sse: true } }).mcp, { http: true, sse: true })
  assert.deepEqual(mapAcpCapabilities('v1', { mcpCapabilities: { http: true } }).mcp, { http: true, sse: false })
  assert.deepEqual(mapAcpCapabilities('v1', {}).mcp, { http: false, sse: false })
})

test('applyCapabilityPolicy: 策略只能收窄', () => {
  const declared = mapAcpCapabilities('v1', { loadSession: true })
  const policy = mapAcpCapabilities('v1', {})
  assert.equal(applyCapabilityPolicy(declared, policy).history.load, false)
  assert.equal(applyCapabilityPolicy(declared, null).history.load, true)
})

test('buildAcpClientCapabilities: 不声明 fs / terminal，只保留双向交互能力', () => {
  const capabilities = buildAcpClientCapabilities({
    filesystem: { readTextFile: true, writeTextFile: false },
    terminal: { create: true, output: true, waitForExit: true, kill: true, release: true },
    permissions: { request: true },
    elicitation: { form: true, url: false },
    mcp: { forward: false },
  })
  // 即使广告打开 fs / terminal 也不声明：文件 / 终端工具一律用 agent 自己的。
  assert.equal('fs' in capabilities, false)
  assert.equal('terminal' in capabilities, false)
  // Qoder CN 要求 elicitation 是对象；统一发空对象，CodeBuddy 也接受。
  assert.deepEqual(capabilities.elicitation, {})
  assert.equal(capabilities.mcp, false)
})

test('mapAcpCapabilities: 对象出现即支持（Qoder CN 的 sessionCapabilities 风格）', () => {
  const capabilities = mapAcpCapabilities('v1', {
    loadSession: true,
    sessionCapabilities: { list: {}, close: {}, delete: {}, fork: {}, resume: {}, additionalDirectories: {} },
  })
  assert.equal(capabilities.history.list, true)
  assert.equal(capabilities.history.close, true)
  assert.equal(capabilities.history.fork, true)
  assert.equal(capabilities.history.resume, true)
  assert.equal(capabilities.history.load, true)
  assert.equal(capabilities.actions.steer, false)
})

test('buildAcpClientCapabilities: 没有 elicitation 能力时不发该字段', () => {
  const capabilities = buildAcpClientCapabilities({
    filesystem: { readTextFile: true, writeTextFile: true },
    terminal: { create: true, output: true, waitForExit: true, kill: true, release: true },
    permissions: { request: true },
    elicitation: { form: false, url: false },
    mcp: { forward: true },
  })
  assert.equal('elicitation' in capabilities, false)
})
