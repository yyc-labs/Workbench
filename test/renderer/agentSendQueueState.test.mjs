import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AGENT_QUEUE_INJECT_UNCONFIRMED, isAgentQueueItemPendingDelivery, isAgentQueueItemUnconfirmed, resolveAgentQueueSteerState } = loadTsModule('src/core/renderer/lib/agentSendQueueState.ts')

/** 队列项的默认形态：排队中的普通消息。 */
function queuedMessage(overrides = {}) {
  return {
    id: 'q-1',
    projectId: 'p',
    threadId: 't',
    modelId: 'm',
    prompt: '别给我打包，我只是告诉你没更新',
    createdAt: 1,
    ...overrides,
  }
}

function interjection(content, at) {
  return { id: `user-steer-${at}`, role: 'user', content, at, interjection: true }
}

test('回执 messageId 命中插话即移出队列，即使本轮还在跑', () => {
  const item = queuedMessage({ sending: true, sendingAt: 100, steerMessageId: 'user-steer-150' })
  const messages = [interjection('别给我打包，我只是告诉你没更新', 150)]
  assert.equal(resolveAgentQueueSteerState({ item, runActive: true, messages }), 'remove')
})

test('回执丢失时按内容 + 插话时间对账', () => {
  const item = queuedMessage({ sending: true, sendingAt: 100 })
  const messages = [interjection('别给我打包，我只是告诉你没更新', 150)]
  assert.equal(resolveAgentQueueSteerState({ item, runActive: false, messages }), 'remove')
})

test('插话早于本次点击（sendingAt）的不算本次落地', () => {
  const item = queuedMessage({ sending: true, sendingAt: 200 })
  const messages = [interjection('别给我打包，我只是告诉你没更新', 150)]
  assert.equal(resolveAgentQueueSteerState({ item, runActive: true, messages }), 'wait')
})

test('本轮仍在跑、还没消费到 → 继续等，不改状态', () => {
  const item = queuedMessage({ sending: true, sendingAt: 100, steerMessageId: 'user-steer-100' })
  assert.equal(resolveAgentQueueSteerState({ item, runActive: true, messages: [] }), 'wait')
})

test('本轮已结束仍没见到插话 → 标「未确认」，不放回自动派发', () => {
  const item = queuedMessage({ sending: true, sendingAt: 100, steerMessageId: 'user-steer-100' })
  assert.equal(resolveAgentQueueSteerState({ item, runActive: false, messages: [] }), 'flag-unconfirmed')
})

test('已标「未确认」的条目不再重复写入（避免自激渲染）', () => {
  const item = queuedMessage({ sending: false, sendingAt: 100, steerMessageId: 'user-steer-100', error: AGENT_QUEUE_INJECT_UNCONFIRMED })
  assert.equal(resolveAgentQueueSteerState({ item, runActive: false, messages: [] }), 'wait')
})

test('从未点过立即发送的普通排队项不受影响', () => {
  const item = queuedMessage()
  assert.equal(resolveAgentQueueSteerState({ item, runActive: false, messages: [] }), 'wait')
})

test('等待落地的条目不被派发器挑走', () => {
  assert.equal(isAgentQueueItemPendingDelivery(queuedMessage({ sending: true })), true)
  assert.equal(isAgentQueueItemPendingDelivery(queuedMessage({ steerMessageId: 'user-steer-100' })), true)
  assert.equal(isAgentQueueItemPendingDelivery(queuedMessage({ error: AGENT_QUEUE_INJECT_UNCONFIRMED })), true)
  assert.equal(isAgentQueueItemPendingDelivery(queuedMessage()), false)
})

test('「未确认」标记与普通发送失败区分开', () => {
  assert.equal(isAgentQueueItemUnconfirmed(queuedMessage({ error: AGENT_QUEUE_INJECT_UNCONFIRMED })), true)
  assert.equal(isAgentQueueItemUnconfirmed(queuedMessage({ error: 'send-failed' })), false)
  assert.equal(isAgentQueueItemUnconfirmed(queuedMessage()), false)
})