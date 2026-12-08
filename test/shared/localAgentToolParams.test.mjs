import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { formatLocalAgentToolParamValue, localAgentToolParamKeys, summarizeLocalAgentToolParams } = loadTsModule('src/core/shared/localAgent/tool-params.ts')
const { extractStreamToolParams } = loadTsModule('src/core/electron/main/local-agent/providers/shared.ts')

test('run_command shows the command first, then the flags that change it', () => {
  const params = summarizeLocalAgentToolParams('run_command', { command: 'npm test', cwd: 'src/core', timeoutSec: 240, reason: 'verify' })
  assert.deepEqual(params, [
    { name: 'command', value: 'npm test' },
    { name: 'cwd', value: 'src/core' },
    { name: 'timeoutSec', value: '240' },
    { name: 'reason', value: 'verify' },
  ])
})

test('tools without a path still show what they act on', () => {
  assert.deepEqual(summarizeLocalAgentToolParams('browser_navigate', { url: 'https://example.com/docs' }), [{ name: 'url', value: 'https://example.com/docs' }])
  assert.deepEqual(summarizeLocalAgentToolParams('app_start_run_task', { taskId: 'dev' }), [{ name: 'taskId', value: 'dev' }])
  assert.deepEqual(summarizeLocalAgentToolParams('browser_press_key', { key: 'Enter' }), [{ name: 'key', value: 'Enter' }])
})

test('search filters are listed after the target', () => {
  const params = summarizeLocalAgentToolParams('search_text', { query: 'agent', path: 'src', includeGlobs: ['src/**/*.ts'], regex: true })
  assert.deepEqual(params, [
    { name: 'path', value: 'src' },
    { name: 'query', value: 'agent' },
    { name: 'regex', value: 'true' },
    { name: 'includeGlobs', value: 'src/**/*.ts' },
  ])
})

test('sha256 and file bodies never reach the card', () => {
  const params = summarizeLocalAgentToolParams('write_file', { path: 'docs/a.md', content: '# 标题'.repeat(200), mode: 'create', expectedSha256: 'a'.repeat(64) })
  assert.deepEqual(params, [
    { name: 'path', value: 'docs/a.md' },
    { name: 'mode', value: 'create' },
  ])
})

test('object arrays collapse to a count, string arrays stay readable', () => {
  assert.deepEqual(summarizeLocalAgentToolParams('patch_file', { path: 'src/a.ts', ops: [{ type: 'append' }, { type: 'append' }] }), [
    { name: 'path', value: 'src/a.ts' },
    { name: 'ops', value: '2' },
  ])
  assert.deepEqual(summarizeLocalAgentToolParams('edit_file', { path: 'src/a.ts', edits: [{ op: 'replace' }, { op: 'append' }] }), [
    { name: 'path', value: 'src/a.ts' },
    { name: 'edits', value: '2' },
  ])
  assert.deepEqual(summarizeLocalAgentToolParams('app_manage_run_task', { action: 'stop', taskId: 'dev' }), [
    { name: 'action', value: 'stop' },
    { name: 'taskId', value: 'dev' },
  ])
  assert.deepEqual(summarizeLocalAgentToolParams('browser_select_option', { ref: 'e7', values: ['a', 'b'] }), [
    { name: 'ref', value: 'e7' },
    { name: 'values', value: 'a,b' },
  ])
})

test('long values are clipped to one line', () => {
  const long = 'x'.repeat(200)
  const clipped = formatLocalAgentToolParamValue('query', `${long}\n\n第二行`)
  assert.ok(clipped && clipped.length <= 72)
  assert.ok(clipped.endsWith('…'))
  assert.ok(!clipped.includes('\n'))
})

test('unknown tools fall back to the first scalar arguments', () => {
  const params = summarizeLocalAgentToolParams('ext_mcp_tool', { name: 'search', payload: { nested: true }, limit: 5 })
  assert.deepEqual(params, [
    { name: 'name', value: 'search' },
    { name: 'limit', value: '5' },
  ])
  assert.deepEqual(summarizeLocalAgentToolParams('ext_mcp_tool', null), [])
})

test('a tool with no displayable parameter returns nothing', () => {
  assert.deepEqual(summarizeLocalAgentToolParams('browser_cleanup', {}), [])
  assert.ok(localAgentToolParamKeys('browser_screenshot').includes('fullPage'))
})

test('streamed partial arguments already expose the target', () => {
  // 已完成的字段先亮出来；还在写的那一段（字符串未闭合）等下一块。
  assert.deepEqual(extractStreamToolParams('run_command', '{"command":"git status","cwd":"src/co'), [{ name: 'command', value: 'git status' }])
  assert.deepEqual(extractStreamToolParams('browser_wait_for', '{"text":"Sign in","timeoutMs":30'), [
    { name: 'text', value: 'Sign in' },
    { name: 'timeoutMs', value: '30' },
  ])
  assert.deepEqual(extractStreamToolParams('read_file', '{"pa'), [])
})
