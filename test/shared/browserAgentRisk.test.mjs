import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { assessBrowserRisk } = loadTsModule('src/core/electron/main/browser-agent/risk.ts')
const { countStepNodes, normalizeBrowserStepsInput } = loadTsModule('src/core/electron/main/browser-agent/browser-steps/schema.ts')

test('risk assessment takes the highest of declared and detected levels', () => {
  assert.equal(assessBrowserRisk({ action: 'screenshot' }).level, 0)
  assert.equal(assessBrowserRisk({ action: 'fill', label: 'Email' }).level, 1)
  assert.equal(assessBrowserRisk({ action: 'click', label: 'Submit form' }).level, 2)
  assert.equal(assessBrowserRisk({ action: 'click', label: 'Delete account' }).level, 3)
  assert.equal(assessBrowserRisk({ action: 'click', label: 'Place order' }).level, 3)
  // 声明等级不能被检测降低。
  assert.equal(assessBrowserRisk({ action: 'click', label: 'Submit', declared: 3 }).level, 3)
  assert.equal(assessBrowserRisk({ action: 'hover', declared: 2 }).level, 2)
  assert.equal(assessBrowserRisk({ action: 'goto' }).level, 1)
})

test('browser_steps input normalizes limits and expanding step counts', () => {
  const input = normalizeBrowserStepsInput({
    steps: [
      { action: 'click', target: { ref: 'e1' } },
      { action: 'repeat', times: 3, steps: [{ action: 'press', key: 'Tab' }] },
      { action: 'if', target: { text: 'Done' }, then: [{ action: 'screenshot' }], else: [{ action: 'scroll', direction: 'down' }] },
    ],
    limits: { timeoutMs: 999_999, maxSteps: 999 },
  })
  assert.ok(input)
  assert.equal(input.limits.timeoutMs, 120_000)
  assert.equal(input.limits.maxSteps, 200)
  assert.equal(countStepNodes(input.steps), 1 + 1 + 3 + 1 + 1 + 1)
  assert.equal(normalizeBrowserStepsInput({ steps: [] }), null)
  assert.equal(normalizeBrowserStepsInput({ steps: [{ action: 'launch-missiles' }] }), null)
})
