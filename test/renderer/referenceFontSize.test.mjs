import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeReferenceFontSize, readReferenceFontSize, referenceFontSizeSpec, saveReferenceFontSize, stepReferenceFontSize } = loadTsModule('src/core/renderer/lib/referenceFontSize.ts')

test('代码与 md 字号默认值/区间', () => {
  const code = referenceFontSizeSpec('code')
  assert.deepEqual({ min: code.min, max: code.max, defaultValue: code.defaultValue, step: code.step }, { min: 10, max: 24, defaultValue: 13, step: 1 })
  const md = referenceFontSizeSpec('md')
  assert.deepEqual({ min: md.min, max: md.max, defaultValue: md.defaultValue, step: md.step }, { min: 12, max: 32, defaultValue: 14, step: 1 })
})

test('normalize 取整并钳制，非法值回落默认', () => {
  assert.equal(normalizeReferenceFontSize('code', 13.6), 14)
  assert.equal(normalizeReferenceFontSize('code', 100), 24)
  assert.equal(normalizeReferenceFontSize('code', 5), 10)
  assert.equal(normalizeReferenceFontSize('md', Number.NaN), 14)
  assert.equal(normalizeReferenceFontSize('md', 32.4), 32)
})

test('step 按步长增减并在两端钳制', () => {
  assert.equal(stepReferenceFontSize('code', 13, 1), 14)
  assert.equal(stepReferenceFontSize('code', 24, 1), 24)
  assert.equal(stepReferenceFontSize('code', 10, -1), 10)
  assert.equal(stepReferenceFontSize('md', 31, 1), 32)
})

test('无 localStorage 时读取回落默认，保存静默忽略', () => {
  assert.equal(readReferenceFontSize('code'), 13)
  assert.equal(readReferenceFontSize('md'), 14)
  assert.doesNotThrow(() => saveReferenceFontSize('code', 18))
})
