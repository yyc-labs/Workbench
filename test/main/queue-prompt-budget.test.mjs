import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { QUEUE_PROMPT_BUDGET_CHARS, QUEUE_PROMPT_MAX_CHARS, applyQueuePromptBudget } = loadTsModule('src/core/electron/main/remote-gateway/router/queue-prompt-budget.ts')

test('keeps prompts that fit both the per-item limit and the total budget', () => {
  const items = applyQueuePromptBudget([
    { runId: 'a', title: 'A', prompt: '看下这个报错' },
    { runId: 'b', title: 'B', prompt: '再补一个测试' },
  ])
  assert.deepEqual(items, [
    { runId: 'a', title: 'A', prompt: '看下这个报错' },
    { runId: 'b', title: 'B', prompt: '再补一个测试' },
  ])
})

test('drops a prompt longer than the steer limit but keeps the rest of the item', () => {
  const tooLong = 'x'.repeat(QUEUE_PROMPT_MAX_CHARS + 1)
  const items = applyQueuePromptBudget([{ runId: 'a', title: 'A', prompt: tooLong }])
  assert.deepEqual(items, [{ runId: 'a', title: 'A' }])
})

test('stops shipping prompts once the frame budget is used up', () => {
  const half = 'y'.repeat(QUEUE_PROMPT_BUDGET_CHARS / 2)
  const items = applyQueuePromptBudget([
    { runId: 'a', prompt: half },
    { runId: 'b', prompt: half },
    { runId: 'c', prompt: half },
  ])
  // 前两条刚好用满预算，第三条退回只给标题：列表本身一条都不丢。
  assert.equal(items.length, 3)
  assert.equal(items[0].prompt, half)
  assert.equal(items[1].prompt, half)
  assert.equal(items[2].prompt, undefined)
  assert.equal(items[2].runId, 'c')
})

test('leaves items without a prompt untouched', () => {
  const items = applyQueuePromptBudget([{ runId: 'a', title: 'A' }])
  assert.deepEqual(items, [{ runId: 'a', title: 'A' }])
})
