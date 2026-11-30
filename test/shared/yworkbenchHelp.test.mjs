import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { YWORKBENCH_HELP_TEXT, buildYworkbenchHelpDoc } = loadTsModule('src/core/shared/yworkbenchHelp.ts')

test('help text pins every top-level command group', () => {
  for (const group of ['yworkbench doctor', 'yworkbench skill', 'yworkbench scene validate', 'yworkbench scene init', 'yworkbench scene docs', 'yworkbench transcript import']) {
    assert.ok(YWORKBENCH_HELP_TEXT.includes(group), `missing: ${group}`)
  }
  assert.ok(YWORKBENCH_HELP_TEXT.includes('npm install -g yworkbench'), 'help must state the npm install route')
  assert.ok(!YWORKBENCH_HELP_TEXT.includes('yworkbench register'), 'launcher registration is gone')
  assert.ok(YWORKBENCH_HELP_TEXT.includes('Exit codes:'))
})

test('help doc wraps the raw help with bilingual capability intros', () => {
  const zh = buildYworkbenchHelpDoc('zh-CN')
  const en = buildYworkbenchHelpDoc('en-US')
  assert.notEqual(zh, en)
  for (const doc of [zh, en]) {
    // 语言描述（intro）必须在命令清单之前，且保留完整 help 正文。
    assert.ok(doc.indexOf('yworkbench') < doc.indexOf('Usage:'))
    assert.ok(doc.includes('Usage:'))
    assert.ok(doc.includes('Exit codes:'))
    assert.ok(!doc.endsWith('\n'), 'pasted doc should not end with a newline (auto-submit guard)')
  }
  assert.ok(zh.includes('基础功能'))
  assert.ok(en.toLowerCase().includes('core capabilities'))
})

test('cli --help output matches the shared help text', (t) => {
  const cli = resolveFromRepo('packages/yworkbench/dist/yworkbench.cjs')
  if (!existsSync(cli)) {
    t.skip('cli bundle not built')
    return
  }
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8', timeout: 60000 })
  assert.equal(result.status, 0)
  assert.equal(result.stdout, YWORKBENCH_HELP_TEXT)
})
