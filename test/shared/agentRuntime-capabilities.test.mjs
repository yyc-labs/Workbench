import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { conservativeCapabilities, normalizeCapabilities, intersectCapabilities, canSend, canSteer, canCancelTurn, canLoadSession, canCancelSubagent, canShowSubagents, hostSupports, CONSERVATIVE_HOST_ADVERTISEMENT, FULL_HOST_ADVERTISEMENT } = loadTsModule('src/core/shared/agentRuntime/capabilities.ts')

test('conservativeCapabilities: acp 只承诺 send / cancel，未知能力为 false', () => {
  const capabilities = conservativeCapabilities('acp')
  assert.equal(capabilities.actions.send, true)
  assert.equal(capabilities.actions.cancel, true)
  assert.equal(capabilities.actions.steer, false)
  assert.equal(capabilities.history.load, false)
  assert.equal(capabilities.subagents.visible, false)
  assert.equal(capabilities.interactions.elicitation, false)
})

test('conservativeCapabilities: native 交互完整，transcript 只读', () => {
  const native = conservativeCapabilities('native')
  assert.equal(native.actions.steer, true)
  assert.equal(native.subagents.visible, true)
  assert.equal(native.history.load, true)

  const transcript = conservativeCapabilities('transcript')
  assert.equal(transcript.actions.send, false)
  assert.equal(transcript.actions.cancel, false)
  assert.equal(transcript.history.list, true)
  assert.equal(transcript.history.load, true)
  assert.equal(transcript.history.subscribe, true)
})

test('normalizeCapabilities: 局部声明补全，非布尔值忽略', () => {
  const capabilities = normalizeCapabilities({ protocol: 'acp', actions: { steer: true }, subagents: { visible: true } }, conservativeCapabilities('acp'))
  assert.equal(capabilities.actions.steer, true)
  assert.equal(capabilities.actions.send, true)
  assert.equal(capabilities.subagents.visible, true)
  assert.equal(capabilities.subagents.cancel, false)

  const ignored = normalizeCapabilities({ protocol: 'acp', actions: { steer: 'yes' } }, conservativeCapabilities('acp'))
  assert.equal(ignored.actions.steer, false)
})

test('intersectCapabilities: 只能收窄，不能放宽', () => {
  const declared = normalizeCapabilities({ protocol: 'acp', actions: { steer: true, send: true }, history: { load: true } }, conservativeCapabilities('acp'))
  const policy = normalizeCapabilities({ protocol: 'acp', actions: { steer: false, send: true }, history: { load: false } }, conservativeCapabilities('acp'))
  const result = intersectCapabilities(declared, policy)
  assert.equal(result.actions.steer, false)
  assert.equal(result.actions.send, true)
  assert.equal(result.history.load, false)
})

test('动作门控：null 能力一律 false', () => {
  assert.equal(canSend(null), false)
  assert.equal(canSteer(undefined), false)
  assert.equal(canCancelTurn(null), false)
  assert.equal(canLoadSession(null), false)
})

test('canCancelSubagent: 需要 Agent 能力与子会话 canCancel 同时成立', () => {
  const capabilities = normalizeCapabilities({ protocol: 'acp', subagents: { visible: true, cancel: true } }, conservativeCapabilities('acp'))
  assert.equal(canShowSubagents(capabilities), true)
  assert.equal(canCancelSubagent(capabilities, { canCancel: true }), true)
  assert.equal(canCancelSubagent(capabilities, { canCancel: false }), false)
  assert.equal(canCancelSubagent(null, { canCancel: true }), false)
})

test('hostSupports: 保守广告不承诺任何能力，完整广告全部可用', () => {
  assert.equal(hostSupports(CONSERVATIVE_HOST_ADVERTISEMENT, 'filesystem.readTextFile'), false)
  assert.equal(hostSupports(CONSERVATIVE_HOST_ADVERTISEMENT, 'terminal.kill'), false)
  assert.equal(hostSupports(FULL_HOST_ADVERTISEMENT, 'filesystem.readTextFile'), true)
  assert.equal(hostSupports(FULL_HOST_ADVERTISEMENT, 'terminal.kill'), true)
  assert.equal(hostSupports(FULL_HOST_ADVERTISEMENT, 'elicitation.url'), true)
  assert.equal(hostSupports(null, 'mcp.forward'), false)
})
