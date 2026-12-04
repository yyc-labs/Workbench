import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { translateMain } = loadTsModule('src/core/electron/main/mainI18n.ts')

/** worker/主进程运行时实际引用的 key；缺键时 translateMain 会回落成 key 本身。 */
const REQUIRED_MAIN_KEYS = [
  'localAgent.context.compressed',
  'localAgent.model.fallback',
  'localAgent.search.limited',
  'localAgent.search.summary',
  'localAgent.stall.nudgeStalled',
  'localAgent.stall.nudgeLast',
  'localAgent.stall.nudgeRepeat',
  'localAgent.stall.stopped',
  'localAgent.stall.nudgePlan',
  'localAgent.stall.planOpenExit',
  'localAgent.stall.repeatHint',
]

test('every local-agent main-process message key resolves in both locales', () => {
  for (const locale of ['en-US', 'zh-CN']) {
    for (const key of REQUIRED_MAIN_KEYS) {
      const value = translateMain(locale, key)
      assert.notEqual(value, key, `${locale} is missing ${key}`)
      assert.ok(value.trim().length > 0, `${locale} has an empty message for ${key}`)
    }
  }
})

test('stall messages interpolate placeholders instead of leaking them literally', () => {
  const message = translateMain('en-US', 'localAgent.stall.planOpenExit', { count: '3' })
  assert.match(message, /3/)
  assert.ok(!message.includes('{count}'))
})

function collectTsFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...collectTsFiles(full))
    else if (entry.name.endsWith('.ts')) files.push(full)
  }
  return files
}

test('every literal translateMain key used in main sources resolves in both locales', () => {
  const root = resolveFromRepo('src/core/electron/main')
  const keys = new Set()
  for (const file of collectTsFiles(root)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/translateMain\([^,]+,\s*'([^']+)'/g)) keys.add(match[1])
  }
  assert.ok(keys.size > 0)
  for (const locale of ['en-US', 'zh-CN']) {
    for (const key of keys) assert.notEqual(translateMain(locale, key), key, `${locale} is missing ${key}`)
  }
})
