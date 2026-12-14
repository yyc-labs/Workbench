import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { deriveContentBlockId, applyContentBlockOp, upsertContentBlocks, projectMessageText, projectMessageReasoning, withProjectedMessageFields } = loadTsModule('src/core/shared/agentRuntime/contentBlocks.ts')

test('deriveContentBlockId: 协议 id 按 kind 加前缀，避免 call/result 撞车', () => {
  assert.equal(deriveContentBlockId({ protocolBlockId: 'tool-1', messageId: 'm1', index: 0, kind: 'tool-call' }), 'tool-call:tool-1')
  assert.equal(deriveContentBlockId({ protocolBlockId: 'tool-1', messageId: 'm1', index: 0, kind: 'tool-result' }), 'tool-result:tool-1')
  assert.equal(deriveContentBlockId({ messageId: 'm1', index: 2, kind: 'text' }), 'm1:2:text')
})

test('applyContentBlockOp: append 只增量拼接文本 / 推理 / 终端输出', () => {
  let blocks = []
  blocks = applyContentBlockOp(blocks, 'append', { blockId: 'b1', kind: 'text', text: '你好', status: 'streaming' })
  blocks = applyContentBlockOp(blocks, 'append', { blockId: 'b1', kind: 'text', text: '，世界', status: 'complete' })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].text, '你好，世界')
  assert.equal(blocks[0].status, 'complete')

  blocks = applyContentBlockOp([], 'append', { blockId: 't1', kind: 'terminal', terminalId: 'term', output: 'a' })
  blocks = applyContentBlockOp(blocks, 'append', { blockId: 't1', kind: 'terminal', terminalId: 'term', output: 'b', exitCode: 0 })
  assert.equal(blocks[0].output, 'ab')
  assert.equal(blocks[0].exitCode, 0)
})

test('applyContentBlockOp: update 缺省字段不覆盖已有值，且幂等', () => {
  const initial = [{ blockId: 'b1', kind: 'text', text: '正文', status: 'streaming' }]
  const updated = applyContentBlockOp(initial, 'update', { blockId: 'b1', kind: 'text', status: 'complete' })
  assert.equal(updated[0].text, '正文')
  assert.equal(updated[0].status, 'complete')
  assert.deepEqual(applyContentBlockOp(updated, 'update', { blockId: 'b1', kind: 'text', status: 'complete' }), updated)
})

test('applyContentBlockOp: replace 整体替换，未知块原样保留', () => {
  const raw = { type: 'mystery', payload: [1, 2, 3] }
  const initial = [{ blockId: 'u1', kind: 'unknown', raw: { type: 'old' } }]
  const replaced = applyContentBlockOp(initial, 'replace', { blockId: 'u1', kind: 'unknown', contentType: 'mystery', raw })
  assert.deepEqual(replaced[0].raw, raw)
  assert.equal(replaced[0].contentType, 'mystery')
})

test('applyContentBlockOp: 非文本块 append 退化为 update，不拼接字符串', () => {
  const tool = { blockId: 'tc', kind: 'tool-call', toolCallId: 'x', title: 'Read' }
  const blocks = applyContentBlockOp([tool], 'append', { ...tool, title: 'Read file' })
  assert.equal(blocks[0].title, 'Read file')
})

test('upsertContentBlocks: 按 blockId 归并，不追加重复项', () => {
  const blocks = upsertContentBlocks(
    [],
    [
      { blockId: 'a', kind: 'text', text: '1' },
      { blockId: 'b', kind: 'reasoning', text: 'r' },
    ],
  )
  const merged = upsertContentBlocks(blocks, [
    { blockId: 'a', kind: 'text', text: '1', status: 'complete' },
    { blockId: 'c', kind: 'text', text: '2' },
  ])
  assert.deepEqual(
    merged.map((block) => block.blockId),
    ['a', 'b', 'c'],
  )
  assert.equal(merged[0].status, 'complete')
})

test('投影：旧字段由 text / reasoning 块生成，原始块不丢弃', () => {
  const blocks = [
    { blockId: 't1', kind: 'text', text: '第一段' },
    { blockId: 'r1', kind: 'reasoning', text: '想一想' },
    { blockId: 't2', kind: 'text', text: '第二段' },
    { blockId: 'u1', kind: 'unknown', raw: { x: 1 } },
  ]
  assert.equal(projectMessageText(blocks), '第一段\n\n第二段')
  assert.equal(projectMessageReasoning(blocks), '想一想')

  const message = withProjectedMessageFields({ id: 'm1', role: 'assistant', content: '旧内容', at: 1, blocks })
  assert.equal(message.content, '第一段\n\n第二段')
  assert.equal(message.reasoning, '想一想')
  assert.equal(message.blocks.length, 4)
})

test('投影：空块不产生内容', () => {
  assert.equal(projectMessageText([]), '')
  assert.equal(projectMessageText(undefined), '')
  assert.equal(projectMessageReasoning([{ blockId: 'x', kind: 'text', text: '' }]), '')
})
