import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { LOCAL_AGENT_TOOL_DEFINITIONS, LOCAL_AGENT_TOOL_SPECS, canRunLocalAgentToolCallsInParallel, localAgentToolDefinitionsForModel, planLocalAgentToolCalls } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')
const { LOCAL_AGENT_TOOL_DESCRIPTORS } = loadTsModule('src/core/shared/localAgent/types.ts')
const { summarizeLocalAgentToolParams } = loadTsModule('src/core/shared/localAgent/tool-params.ts')
const { localAgentMessages } = loadTsModule('src/core/renderer/i18n/messages/localAgent.ts')

test('tool specs have unique names and every app tool is registered', () => {
  const names = LOCAL_AGENT_TOOL_SPECS.map((spec) => spec.name)
  assert.equal(new Set(names).size, names.length)
  for (const name of [
    'list_files',
    'read_file',
    'read_image',
    'search_text',
    'write_file',
    'edit_file',
    'replace_in_file',
    'patch_file',
    'run_command',
    'ask_user',
    'app_git_diff',
    'app_set_thread_title',
    'app_read_requirement',
    'app_search_transcripts',
    'app_manage_run_task',
    'app_list_run_tasks',
    'app_start_run_task',
    'app_stop_run_task',
    'app_get_run_task_output',
  ]) {
    assert.ok(names.includes(name), `missing tool spec: ${name}`)
  }
})

test('model tool definitions are derived from specs and hide classic tools', () => {
  const names = LOCAL_AGENT_TOOL_DEFINITIONS.map((definition) => definition.function.name)
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.includes('edit_file'))
  assert.ok(names.includes('app_manage_run_task'))
  // 经典工具只服务旧快照，新会话不再下发。
  assert.ok(!names.includes('replace_in_file'))
  assert.ok(!names.includes('patch_file'))
  for (const definition of LOCAL_AGENT_TOOL_DEFINITIONS) {
    assert.deepEqual(Object.keys(definition).sort(), ['function', 'type'])
    assert.deepEqual(Object.keys(definition.function).sort(), ['description', 'name', 'parameters'])
  }
})

test('run task tools switch between the merged and split surfaces', () => {
  const merged = localAgentToolDefinitionsForModel(true, false, true, true, true, 'merged').map((definition) => definition.function.name)
  const split = localAgentToolDefinitionsForModel(true, false, true, true, true, 'split').map((definition) => definition.function.name)
  const splitOnly = ['app_list_run_tasks', 'app_start_run_task', 'app_stop_run_task', 'app_get_run_task_output']
  assert.ok(merged.includes('app_manage_run_task'))
  assert.ok(splitOnly.every((name) => !merged.includes(name)))
  assert.ok(split.every((name) => name !== 'app_manage_run_task'))
  assert.ok(splitOnly.every((name) => split.includes(name)))
  assert.equal(merged.length, split.length - 3)
})

test('fine-grained browser tools are classic and only kept for old sessions', () => {
  const names = localAgentToolDefinitionsForModel(true, true).map((definition) => definition.function.name)
  for (const name of ['browser_click', 'browser_type', 'browser_press_key', 'browser_select_option', 'browser_hover', 'browser_scroll', 'browser_screenshot']) {
    assert.ok(!names.includes(name), `${name} should be classic`)
  }
  for (const name of ['browser_snapshot', 'browser_navigate', 'browser_open_file', 'browser_tabs', 'browser_close', 'browser_steps', 'browser_wait_for', 'browser_inject_css']) {
    assert.ok(names.includes(name), `missing browser tool: ${name}`)
  }
})

test('page scripts are gated by the pageScript switch but CSS injection is not', () => {
  const withScript = localAgentToolDefinitionsForModel(true, true, true, true, true, 'merged', true).map((definition) => definition.function.name)
  const withoutScript = localAgentToolDefinitionsForModel(true, true, true, true, true, 'merged', false).map((definition) => definition.function.name)
  assert.ok(withScript.includes('browser_evaluate'))
  assert.ok(!withoutScript.includes('browser_evaluate'))
  assert.ok(withScript.includes('browser_inject_css'))
  assert.ok(withoutScript.includes('browser_inject_css'))
  assert.ok(withScript.includes('browser_wait_for'))
})

test('vision-only tools are filtered out for models without vision', () => {
  const withVision = localAgentToolDefinitionsForModel(true, true).map((definition) => definition.function.name)
  const withoutVision = localAgentToolDefinitionsForModel(false, true).map((definition) => definition.function.name)
  assert.ok(withVision.includes('read_image'))
  assert.ok(!withoutVision.includes('read_image'))
  // 细粒度 browser_screenshot 已是旧会话兼容工具，截图改由 browser_steps 的 screenshot 步骤完成。
  assert.ok(!withVision.includes('browser_screenshot'))
  assert.equal(withoutVision.length, withVision.length - 1)
})

test('browser tools are hidden entirely when the browser is disabled', () => {
  const enabled = localAgentToolDefinitionsForModel(false, true).map((definition) => definition.function.name)
  const disabled = localAgentToolDefinitionsForModel(false, false).map((definition) => definition.function.name)
  assert.ok(enabled.includes('browser_navigate'))
  assert.ok(disabled.every((name) => !name.startsWith('browser_')))
})

test('every tool descriptor has a title and description in both locales', () => {
  for (const locale of ['en-US', 'zh-CN']) {
    const tools = localAgentMessages[locale].localAgent.tools
    for (const descriptor of LOCAL_AGENT_TOOL_DESCRIPTORS) {
      const entry = tools[descriptor.name]
      assert.ok(entry, `${locale} is missing localAgent.tools.${descriptor.name}`)
      assert.ok(entry.title?.trim(), `${locale} is missing localAgent.tools.${descriptor.name}.title`)
      assert.ok(entry.description?.trim(), `${locale} is missing localAgent.tools.${descriptor.name}.description`)
    }
  }
})

test('patch_file joins the write grouping so different files run in parallel', () => {
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'patch_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","ops":[{"type":"append","content":"x"}]}' },
      { name: 'write_file', arguments: '{"path":"src/b.ts","content":"b","mode":"create"}' },
    ]),
    true,
  )
  assert.deepEqual(
    planLocalAgentToolCalls([
      { name: 'patch_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","ops":[{"type":"append","content":"x"}]}' },
      { name: 'patch_file', arguments: '{"path":"src/b.ts","expectedSha256":"other","ops":[{"type":"append","content":"y"}]}' },
    ]),
    {
      mode: 'writes',
      groups: [
        { indexes: [0], baseSha: '' },
        { indexes: [1], baseSha: '' },
      ],
    },
  )
})

test('edit_file rebase grouping depends on anchor-only ops', () => {
  const edit = (file, sha, edits) => ({ name: 'edit_file', arguments: JSON.stringify({ path: file, expectedSha256: sha, edits }) })
  // 不同文件可并发，哪怕含行号 op。
  assert.equal(canRunLocalAgentToolCallsInParallel([edit('src/a.ts', 'base', [{ op: 'replaceRange', startLine: 1, endLine: 1, content: 'x' }]), edit('src/b.ts', 'base', [{ op: 'append', content: 'y' }])]), true)
  // 同文件、全锚点 op、同一基线：可按顺序叠加。
  assert.equal(canRunLocalAgentToolCallsInParallel([edit('src/a.ts', 'base', [{ op: 'replace', oldText: 'a', newText: 'A' }]), edit('./src/a.ts', 'base', [{ op: 'insert', anchor: 'b', position: 'after', content: 'c' }])]), true)
  // 同文件、含行号 op：行号无法 rebase，退回串行，让第二个调用以 FILE_CHANGED 明确失败。
  assert.equal(canRunLocalAgentToolCallsInParallel([edit('src/a.ts', 'base', [{ op: 'replaceRange', startLine: 1, endLine: 1, content: 'x' }]), edit('src/a.ts', 'base', [{ op: 'replace', oldText: 'a', newText: 'A' }])]), false)
  // 同文件锚点 op 但基线不同：不能叠加。
  assert.equal(canRunLocalAgentToolCallsInParallel([edit('src/a.ts', 'base', [{ op: 'replace', oldText: 'a', newText: 'A' }]), edit('src/a.ts', 'other', [{ op: 'replace', oldText: 'b', newText: 'B' }])]), false)
})

test('two patch_file calls on one file stay serial instead of shifting line numbers', () => {
  // patch 的坐标是行号：同文件叠加后行号会错位，所以必须退回串行，让第二个调用以 FILE_CHANGED 明确失败。
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'patch_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","ops":[{"type":"append","content":"x"}]}' },
      { name: 'patch_file', arguments: '{"path":"./src/a.ts","expectedSha256":"base","ops":[{"type":"deleteLines","startLine":1,"endLine":2}]}' },
    ]),
    false,
  )
  // 也不能靠同组的 replace_in_file 重算基线：patch 的行号依然基于旧版本。
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'patch_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","ops":[{"type":"append","content":"x"}]}' },
      { name: 'replace_in_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","oldText":"a","newText":"b"}' },
    ]),
    false,
  )
})

test('read-only batches and write batches run in parallel', () => {
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'read_file', arguments: '{"path":"src/a.ts"}' },
      { name: 'search_text', arguments: '{"query":"agent"}' },
    ]),
    true,
  )
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'write_file', arguments: '{"path":"src/a.ts","content":"a","mode":"create"}' },
      { name: 'replace_in_file', arguments: '{"path":"src/b.ts","expectedSha256":"x","oldText":"a","newText":"b"}' },
    ]),
    true,
  )
})

test('same-file edits on the same base run in one batch', () => {
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'replace_in_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","oldText":"line1","newText":"LINE1"}' },
      { name: 'replace_in_file', arguments: '{"path":"./src/a.ts","expectedSha256":"base","oldText":"line9","newText":"LINE9"}' },
      { name: 'replace_in_file', arguments: '{"path":"SRC/A.ts","expectedSha256":"base","oldText":"line12","newText":"LINE12"}' },
    ]),
    true,
  )
})

test('write plan groups same-file calls in original order', () => {
  const plan = planLocalAgentToolCalls([
    { name: 'replace_in_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","oldText":"a","newText":"A"}' },
    { name: 'write_file', arguments: '{"path":"src/b.ts","content":"b","mode":"create"}' },
    { name: 'replace_in_file', arguments: '{"path":"./src/a.ts","expectedSha256":"base","oldText":"c","newText":"C"}' },
  ])
  assert.deepEqual(plan, {
    mode: 'writes',
    groups: [
      { indexes: [0, 2], baseSha: 'base' },
      { indexes: [1], baseSha: '' },
    ],
  })
})

test('conflicting writes, mixed read/write, and unparsable args stay serial', () => {
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'replace_in_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","oldText":"a","newText":"b"}' },
      { name: 'replace_in_file', arguments: '{"path":"src/a.ts","expectedSha256":"other","oldText":"c","newText":"d"}' },
    ]),
    false,
  )
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'replace_in_file', arguments: '{"path":"src/a.ts","expectedSha256":"base","oldText":"a","newText":"b"}' },
      { name: 'write_file', arguments: '{"path":"src/a.ts","content":"b","mode":"overwrite","expectedSha256":"base"}' },
    ]),
    false,
  )
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'write_file', arguments: '{"path":"src/a.ts","content":"a","mode":"create"}' },
      { name: 'write_file', arguments: '{"path":"src/a.ts","content":"b","mode":"overwrite","expectedSha256":"base"}' },
    ]),
    false,
  )
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'read_file', arguments: '{"path":"src/a.ts"}' },
      { name: 'write_file', arguments: '{"path":"src/b.ts","content":"b","mode":"create"}' },
    ]),
    false,
  )
  assert.equal(
    canRunLocalAgentToolCallsInParallel([
      { name: 'write_file', arguments: '{"path":"src/a.ts","content":"a","mode":"create"}' },
      { name: 'write_file', arguments: 'not json' },
    ]),
    false,
  )
})

test('main-agent-only tools leave the request when disallowed', () => {
  const withTitle = localAgentToolDefinitionsForModel(true, false, true, true, true).map((definition) => definition.function.name)
  const withoutTitle = localAgentToolDefinitionsForModel(true, false, true, true, false).map((definition) => definition.function.name)
  assert.ok(withTitle.includes('app_set_thread_title'))
  assert.ok(!withoutTitle.includes('app_set_thread_title'))
  assert.equal(withoutTitle.length, withTitle.length - 1)
})

test('new browser tools expose compact parameter summaries', () => {
  const wait = summarizeLocalAgentToolParams('browser_wait_for', {
    conditions: [{ type: 'textStable' }, { type: 'element', state: 'hidden' }],
    match: 'all',
  })
  assert.equal(wait[0]?.name, 'conditions')
  assert.match(wait[0]?.value ?? '', /textStable/)

  const evaluate = summarizeLocalAgentToolParams('browser_evaluate', { description: 'Read the reply text', script: '() => 1' })
  assert.equal(evaluate[0]?.name, 'description')
  assert.equal(evaluate[0]?.value, 'Read the reply text')

  const css = summarizeLocalAgentToolParams('browser_inject_css', { scope: 'origin', description: 'Dark reading mode' })
  assert.equal(css[0]?.value, 'origin · Dark reading mode')
})

/**
 * 用户自己开的标签：所有浏览器工具都能用 tabId 指过去，但必须先过 tab-access 审批闸。
 * 这里固定住契约，避免又退回「never inspect the user’s tabs」的自相矛盾。
 */
test('browser tools declare tabId and document the user-tab approval gate', () => {
  const byName = new Map(LOCAL_AGENT_TOOL_SPECS.map((spec) => [spec.name, spec]))
  const paramsOf = (name) => byName.get(name)?.parameters?.properties ?? {}

  for (const name of ['browser_snapshot', 'browser_screenshot', 'browser_steps', 'browser_evaluate', 'browser_wait_for', 'browser_run', 'browser_inject_css']) {
    assert.ok(paramsOf(name).tabId, `${name} must expose tabId so a user tab can be targeted`)
    assert.match(byName.get(name).description, /approval/i, `${name} description should state the user-tab approval rule`)
  }

  // navigate 没有 tabId：开页面永远落在自己的标签上，措辞不能再说「不许看用户标签」。
  const navigate = byName.get('browser_navigate').description
  assert.equal(paramsOf('browser_navigate').tabId, undefined)
  assert.doesNotMatch(navigate, /never inspect or control the user/i)
  assert.match(navigate, /takes no tabId/i)
})
