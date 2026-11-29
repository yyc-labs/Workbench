import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const mod = loadTsModule('src/core/shared/agentHistory/dispatchMarker.ts')

const row = (sessionKey, extra = {}) => ({ sessionKey, agent: 'claude', updatedAt: '2026-11-28T10:00:00.000Z', title: null, previewMessages: [], ...extra })

test('marker: bracketed id is self-delimiting', () => {
  assert.equal(mod.agentDispatchMarker('req-1'), '[#req-1]')
  const withMarker = row('a', { title: '[#req-1] 请处理下面这条项目需求' })
  const sibling = row('b', { title: '[#req-12] 请处理下面这条项目需求' })
  assert.equal(mod.hasAgentDispatchMarker(withMarker, 'req-1'), true)
  // 相邻 id 互为前缀时不能误命中（闭合的 ] 负责这件事）。
  assert.equal(mod.hasAgentDispatchMarker(sibling, 'req-1'), false)
})

test('marker: title or preview text both count', () => {
  assert.equal(mod.hasAgentDispatchMarker(row('a', { title: '[#hnd-3f9a] 请先完整阅读并加载这份转交上下文文件' }), 'hnd-3f9a'), true)
  assert.equal(mod.hasAgentDispatchMarker(row('a', { previewMessages: [{ role: 'user', text: '[#hnd-3f9a] 请先完整阅读' }] }), 'hnd-3f9a'), true)
  // 截断到标记中途不算命中
  assert.equal(mod.hasAgentDispatchMarker(row('a', { title: '[#hnd-' }), 'hnd-3f9a'), false)
})

test('load prompt: 拼装与反解闭环，包路径缺失也有可用文案', () => {
  const prompt = mod.buildAgentHandoffLoadPrompt({ id: 'hnd-19276d7f59d3bed4', packagePath: 'C:\\Users\\me\\handoff\\hnd-19276d7f59d3bed4.md' })
  assert.ok(prompt.startsWith('[#hnd-19276d7f59d3bed4] 请先完整阅读并加载这份转交上下文文件：C:\\Users\\me\\handoff\\hnd-19276d7f59d3bed4.md'))
  assert.equal(mod.extractAgentDispatchMarkerId(prompt), 'hnd-19276d7f59d3bed4')
  // 包被清理时锚点仍在，粘贴出去不至于引用一个不存在的文件。
  const missing = mod.buildAgentHandoffLoadPrompt({ id: 'hnd-19276d7f59d3bed4', packagePath: null })
  assert.ok(missing.startsWith('[#hnd-19276d7f59d3bed4] '))
  assert.ok(!missing.includes('：null'))
})

test('matcher: takes the first hit in list order', () => {
  const rows = [row('newest', { title: '随便一个会话' }), row('target', { title: '[#req-1] 请处理下面这条项目需求' }), row('older', { previewMessages: [{ role: 'user', text: '[#req-1] 请处理下面这条项目需求' }] })]
  assert.equal(mod.findSessionByDispatchMarker(rows, 'req-1').sessionKey, 'target')
  assert.equal(mod.findSessionByDispatchMarker(rows, 'req-9'), null)
  assert.equal(mod.findSessionByDispatchMarker([], 'req-1'), null)
})

test('extractor: 从标题/正文反解出记录 id', () => {
  const prompt = '[#hnd-19276d7f59d3bed4] 请先完整阅读并加载这份转交上下文文件：C:\Users\me\AppData\Roaming\workbench\agent-history\handoff\hnd-19276d7f59d3bed4.md。'
  assert.equal(mod.extractAgentDispatchMarkerId(prompt), 'hnd-19276d7f59d3bed4')
  // 没有锚点 / 锚点被截断 / 空值都返回 null。
  assert.equal(mod.extractAgentDispatchMarkerId('随便一个标题'), null)
  assert.equal(mod.extractAgentDispatchMarkerId('[#hnd-19'), null)
  assert.equal(mod.extractAgentDispatchMarkerId(null, undefined, ''), null)
  // 入参顺序即优先级：先命中的那个返回。
  assert.equal(mod.extractAgentDispatchMarkerId('[#req-12] 第一条', '[#req-1] 第二条'), 'req-12')
  // 标记里塞了非法字符（路径穿越、空白、斜杠）不算命中。
  assert.equal(mod.extractAgentDispatchMarkerId('[#../etc/passwd] x'), null)
  assert.equal(mod.extractAgentDispatchMarkerId('[#a b] x'), null)
})
