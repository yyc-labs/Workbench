import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { isLocalAgentTurnStart } = loadTsModule('src/core/renderer/pages/agent/agent.ui.ts')

test('带自己 run 的用户消息一律是新一轮开头', () => {
  assert.equal(isLocalAgentTurnStart(true, 'running'), true)
  assert.equal(isLocalAgentTurnStart(true, 'success'), true)
  assert.equal(isLocalAgentTurnStart(true, null), true)
})

test('上一轮已结束后，没有 run 的用户消息（发送回显）也是新一轮开头', () => {
  // 回显先于 run 落盘：若当成插队消息，上一轮的改动大卡片会被跳过，消息先占住卡片位置再往下跳。
  assert.equal(isLocalAgentTurnStart(false, 'success'), true)
  assert.equal(isLocalAgentTurnStart(false, 'failed'), true)
  assert.equal(isLocalAgentTurnStart(false, 'cancelled'), true)
  assert.equal(isLocalAgentTurnStart(false, 'stalled'), true)
})

test('本轮还在跑时，没有 run 的用户消息是插队消息，不结束本轮', () => {
  assert.equal(isLocalAgentTurnStart(false, 'running'), false)
  assert.equal(isLocalAgentTurnStart(false, 'waiting-approval'), false)
  assert.equal(isLocalAgentTurnStart(false, 'retrying'), false)
})

test('完全没有 run 信息时保持旧行为：不当成分轮边界', () => {
  assert.equal(isLocalAgentTurnStart(false, null), false)
  assert.equal(isLocalAgentTurnStart(false, undefined), false)
})
