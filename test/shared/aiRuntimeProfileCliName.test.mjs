import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { getAiRuntimeProfileCliName } = loadTsModule('src/core/shared/aiRuntimeProfiles.ts')

test('getAiRuntimeProfileCliName reports the actual CLI for non-built-in agents', () => {
  assert.equal(getAiRuntimeProfileCliName({ id: 'p', name: 'n', kind: 'native', command: 'grok', args: [] }), 'grok')
  assert.equal(getAiRuntimeProfileCliName({ id: 'p', name: 'n', kind: 'native', command: 'qodercli-cn --dangerously-skip-permissions "hi"', args: [] }), 'qodercli-cn')
})

test('getAiRuntimeProfileCliName strips directory, suffix and surrounding quotes', () => {
  assert.equal(getAiRuntimeProfileCliName({ id: 'p', name: 'n', kind: 'native', command: 'C:\\bin\\grok.exe', args: [] }), 'grok')
  assert.equal(getAiRuntimeProfileCliName({ id: 'p', name: 'n', kind: 'native', command: '/usr/local/bin/claude', args: [] }), 'claude')
  assert.equal(getAiRuntimeProfileCliName({ id: 'p', name: 'n', kind: 'native', command: '"C:\\Program Files\\grok.cmd" --resume abc', args: [] }), 'grok')
})

test('getAiRuntimeProfileCliName falls back to the cli hint and the default cli', () => {
  assert.equal(getAiRuntimeProfileCliName({ id: 'p', name: 'n', kind: 'native', cli: 'codex', args: [] }), 'codex')
  assert.equal(getAiRuntimeProfileCliName(null, 'codebuddy'), 'codebuddy')
  assert.equal(getAiRuntimeProfileCliName(undefined), 'claude')
})
