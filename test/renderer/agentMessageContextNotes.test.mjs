import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { isEchoMessage } = loadTsModule('src/core/renderer/pages/agent/useAgentPendingEcho.ts')

const tabNote = { id: 'tab:tab-1', kind: 'browser-tab', title: 'Docs', text: 'URL: https://example.com/docs\ntabId: tab-1' }

test('只有上下文引用时：乐观回显与落盘消息按备注 id 认定为同一条', () => {
  const echo = { id: 'echo-1', role: 'user', content: '', at: 1_000, contextNotes: [tabNote] }
  // worker 落盘的用户消息：正文同样为空，引用随消息一起回来。
  const real = { id: 'user-1', role: 'user', content: '', at: 1_200, contextNotes: [tabNote] }
  assert.equal(isEchoMessage(real, echo), true)
})

test('落盘消息丢了引用时不算同一条：回显继续撑住，不会静默换成没有引用的气泡', () => {
  const echo = { id: 'echo-1', role: 'user', content: '', at: 1_000, contextNotes: [tabNote] }
  const real = { id: 'user-1', role: 'user', content: '', at: 1_200 }
  assert.equal(isEchoMessage(real, echo), false)
})

test('引用不同（换了标签）时不认定为同一条', () => {
  const echo = { id: 'echo-1', role: 'user', content: '', at: 1_000, contextNotes: [tabNote] }
  const real = { id: 'user-1', role: 'user', content: '', at: 1_200, contextNotes: [{ ...tabNote, id: 'tab:tab-2' }] }
  assert.equal(isEchoMessage(real, echo), false)
})

test('有正文时仍按正文判定，引用不参与比较', () => {
  const echo = { id: 'echo-1', role: 'user', content: '看一下这个页面', at: 1_000, contextNotes: [tabNote] }
  const real = { id: 'user-1', role: 'user', content: '看一下这个页面', at: 1_200, contextNotes: [tabNote] }
  assert.equal(isEchoMessage(real, echo), true)
  assert.equal(isEchoMessage({ ...real, content: '别的内容' }, echo), false)
})