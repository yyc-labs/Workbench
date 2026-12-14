import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const ref = { agentId: 'a', connectionId: 'c', projectId: 'p', sessionId: 's1' }
const other = { ...ref, sessionId: 's2' }

test('EventBus: 会话订阅与全局订阅分别收到对应事件', () => {
  const bus = new AgentEventBus()
  const sessionEvents = []
  const allEvents = []
  const off = bus.subscribe(ref, (envelope) => sessionEvents.push(envelope))
  bus.subscribeAll((envelope) => allEvents.push(envelope))

  bus.publish({ sessionRef: ref, event: { type: 'mode', mode: 'a' } })
  bus.publish({ sessionRef: other, event: { type: 'mode', mode: 'b' } })
  assert.equal(sessionEvents.length, 1)
  assert.equal(sessionEvents[0].event.mode, 'a')
  assert.equal(allEvents.length, 2)

  off()
  bus.publish({ sessionRef: ref, event: { type: 'mode', mode: 'c' } })
  assert.equal(sessionEvents.length, 1)
  assert.equal(allEvents.length, 3)
})

test('EventBus: 单个订阅者异常不影响其他订阅', () => {
  const bus = new AgentEventBus()
  const received = []
  bus.subscribe(ref, () => {
    throw new Error('boom')
  })
  bus.subscribe(ref, (envelope) => received.push(envelope))
  bus.publish({ sessionRef: ref, event: { type: 'mode', mode: 'a' } })
  assert.equal(received.length, 1)
})
