import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentTurnScheduler } = loadTsModule('src/core/electron/main/agent-runtime/sessions/turn-scheduler.ts')

const conn = 'conn-1'
const s1 = { agentId: 'a', connectionId: conn, projectId: 'p', sessionId: 's1' }
const s2 = { ...s1, sessionId: 's2' }

test('会话串行: 同一会话第二个 Turn 必须等第一个结束', () => {
  const scheduler = new AgentTurnScheduler()
  scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 1 })
  scheduler.enqueue({ operationId: 'op2', sessionRef: s1, messageRef: 'm2', enqueuedAt: 2 })

  const first = scheduler.takeNext()
  assert.equal(first.operationId, 'op1')
  assert.equal(scheduler.peekNext(), null)
  assert.equal(scheduler.hasRunning(s1), true)

  scheduler.finish('op1', 'completed')
  const second = scheduler.takeNext()
  assert.equal(second.operationId, 'op2')
  scheduler.finish('op2', 'completed')
})

test('跨会话公平: 最早入队的先运行，不与运行中 Turn 抢占', () => {
  const scheduler = new AgentTurnScheduler()
  scheduler.enqueue({ operationId: 'op2', sessionRef: s2, messageRef: 'm2', enqueuedAt: 20 })
  scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 10 })

  const first = scheduler.takeNext()
  assert.equal(first.operationId, 'op1')
  assert.equal(scheduler.peekNext(), null)
  scheduler.finish('op1', 'completed')
  const second = scheduler.takeNext()
  assert.equal(second.operationId, 'op2')
})

test('连接并发: 默认 1，可显式提升且不超限', () => {
  const scheduler = new AgentTurnScheduler()
  scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 1 })
  scheduler.enqueue({ operationId: 'op2', sessionRef: s2, messageRef: 'm2', enqueuedAt: 2 })

  assert.equal(scheduler.takeNext().operationId, 'op1')
  assert.equal(scheduler.peekNext(), null)
  scheduler.finish('op1', 'completed')

  scheduler.setConnectionConcurrency(conn, 2)
  scheduler.enqueue({ operationId: 'op3', sessionRef: s1, messageRef: 'm3', enqueuedAt: 3 })
  scheduler.enqueue({ operationId: 'op4', sessionRef: s2, messageRef: 'm4', enqueuedAt: 4 })
  assert.equal(scheduler.takeNext().operationId, 'op2')
  assert.equal(scheduler.takeNext().operationId, 'op3')
  assert.equal(scheduler.runningCount(conn), 2)
  assert.equal(scheduler.peekNext(), null)
})

test('连接并发: 达到上限后排队，完成一个再补位', () => {
  const scheduler = new AgentTurnScheduler()
  scheduler.setConnectionConcurrency(conn, 2)
  const s3 = { ...s1, sessionId: 's3' }
  scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 1 })
  scheduler.enqueue({ operationId: 'op2', sessionRef: s2, messageRef: 'm2', enqueuedAt: 2 })
  scheduler.enqueue({ operationId: 'op3', sessionRef: s3, messageRef: 'm3', enqueuedAt: 3 })

  assert.equal(scheduler.takeNext().operationId, 'op1')
  assert.equal(scheduler.takeNext().operationId, 'op2')
  assert.equal(scheduler.takeNext(), null)
  scheduler.finish('op1', 'completed')
  assert.equal(scheduler.takeNext().operationId, 'op3')
})

test('operationId 幂等: 重复提交返回已有 Turn，完成后返回上次结果', () => {
  const scheduler = new AgentTurnScheduler()
  const first = scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 1 })
  assert.equal(first.kind, 'enqueued')
  const duplicate = scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 2 })
  assert.equal(duplicate.kind, 'existing')

  scheduler.takeNext()
  scheduler.finish('op1', 'failed')
  const after = scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1' })
  assert.equal(after.kind, 'completed')
  assert.equal(after.outcome, 'failed')
})

test('撤回: 只能撤 queued，sentcing 只能 cancel', () => {
  const scheduler = new AgentTurnScheduler()
  scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 1 })
  assert.equal(scheduler.withdraw('op1'), true)
  assert.equal(scheduler.queuedCount, 0)

  scheduler.enqueue({ operationId: 'op2', sessionRef: s1, messageRef: 'm2', enqueuedAt: 2 })
  scheduler.takeNext()
  assert.equal(scheduler.withdraw('op2'), false)
})

test('delivery-unknown: 释放占用，重启恢复 sending 降级', () => {
  const scheduler = new AgentTurnScheduler()
  scheduler.enqueue({ operationId: 'op1', sessionRef: s1, messageRef: 'm1', enqueuedAt: 1 })
  scheduler.takeNext()
  assert.equal(scheduler.markDeliveryUnknown('op1'), true)
  assert.equal(scheduler.runningCount(conn), 0)
  assert.deepEqual(
    scheduler.snapshot(s1).map((turn) => turn.state),
    ['delivery-unknown'],
  )

  scheduler.resolveDeliveryUnknown('op1')
  scheduler.enqueue({ operationId: 'op2', sessionRef: s1, messageRef: 'm2', enqueuedAt: 2 })
  scheduler.takeNext()
  scheduler.snapshot(s1)

  const restored = new AgentTurnScheduler()
  restored.restore([
    { sessionRef: s1, turn: { operationId: 'q1', messageRef: 'm1', enqueuedAt: 1, state: 'queued' } },
    { sessionRef: s2, turn: { operationId: 'q2', messageRef: 'm2', enqueuedAt: 2, state: 'sending' } },
  ])
  assert.deepEqual(
    restored.snapshot(s2).map((turn) => turn.state),
    ['delivery-unknown'],
  )
  assert.equal(restored.takeNext().operationId, 'q1')
})
