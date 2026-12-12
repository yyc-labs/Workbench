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
  // 上传是把本机文件交给页面，至少 L2。
  assert.equal(assessBrowserRisk({ action: 'upload' }).level, 2)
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

test('browser_steps accepts selector/xpath targets, force and upload files', () => {
  const input = normalizeBrowserStepsInput({
    steps: [
      { action: 'click', target: { selector: '.ud__select', force: true } },
      { action: 'fill', target: { xpath: '//input[@name="name"]' }, value: 'Alex', force: true },
      { action: 'upload', target: { selector: 'input[type=file]' }, files: ['简历/a.pdf', '  ', '简历/b.pdf'] },
      { action: 'upload', target: { selector: 'input[type=file]' }, files: Array.from({ length: 9 }, (_, i) => `f${i}.pdf`) },
    ],
  })
  assert.ok(input)
  const [click, fill, upload, many] = input.steps
  assert.equal(click.target.selector, '.ud__select')
  assert.equal(click.target.force, true)
  assert.equal(fill.target.xpath, '//input[@name="name"]')
  assert.equal(fill.force, true)
  assert.deepEqual(upload.files, ['简历/a.pdf', '简历/b.pdf'])
  assert.equal(many.files.length, 5)
  // 不给 files 的 upload 仍会被规范保留（执行层会报 INVALID_ARGS），不应默默丢掉步骤。
  const noFiles = normalizeBrowserStepsInput({ steps: [{ action: 'upload', target: { selector: 'input' } }] })
  assert.equal(noFiles.steps[0].action, 'upload')
  assert.equal(noFiles.steps[0].files, undefined)
})
