import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { LOCAL_AGENT_TOOL_DEFINITIONS, LOCAL_AGENT_TOOL_SPECS, buildLocalAgentToolPromptSection, canRunLocalAgentToolCallsInParallel, localAgentToolDefinitionsForModel, planLocalAgentToolCalls } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')
const { LOCAL_AGENT_TOOL_DESCRIPTORS } = loadTsModule('src/core/shared/localAgent/types.ts')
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
    'replace_in_file',
    'patch_file',
    'run_command',
    'ask_user',
    'app_git_diff',
    'app_set_thread_title',
    'app_read_requirement',
    'app_search_transcripts',
    'app_list_run_tasks',
    'app_start_run_task',
    'app_stop_run_task',
    'app_get_run_task_output',
  ]) {
    assert.ok(names.includes(name), `missing tool spec: ${name}`)
  }
})

test('model tool definitions are derived from specs without prompt notes', () => {
  assert.equal(LOCAL_AGENT_TOOL_DEFINITIONS.length, LOCAL_AGENT_TOOL_SPECS.length)
  for (const definition of LOCAL_AGENT_TOOL_DEFINITIONS) {
    assert.deepEqual(Object.keys(definition).sort(), ['function', 'type'])
    assert.deepEqual(Object.keys(definition.function).sort(), ['description', 'name', 'parameters'])
    assert.ok(!('promptNotes' in definition.function))
  }
})

test('system prompt section is generated from prompt notes', () => {
  const section = buildLocalAgentToolPromptSection(true, true)
  for (const spec of LOCAL_AGENT_TOOL_SPECS) {
    if (!spec.promptNotes?.length) continue
    assert.ok(section.includes(`${spec.name}:`), `prompt section missing ${spec.name}`)
    for (const note of spec.promptNotes) assert.ok(section.includes(note), `prompt section missing note for ${spec.name}`)
  }
  assert.ok(section.includes('app_git_diff:'))
  assert.ok(section.includes('app_search_transcripts:'))
})

test('vision-only tools are filtered out for models without vision', () => {
  const withVision = localAgentToolDefinitionsForModel(true, true).map((definition) => definition.function.name)
  const withoutVision = localAgentToolDefinitionsForModel(false, true).map((definition) => definition.function.name)
  assert.ok(withVision.includes('read_image'))
  assert.ok(withVision.includes('browser_screenshot'))
  assert.ok(!withoutVision.includes('read_image'))
  assert.ok(!withoutVision.includes('browser_screenshot'))
  assert.equal(withoutVision.length, withVision.length - 2)

  const sectionWithoutVision = buildLocalAgentToolPromptSection(false, true)
  assert.ok(!sectionWithoutVision.includes('read_image:'))
  assert.ok(sectionWithoutVision.includes('read_file:'))
})

test('browser tools are hidden entirely when the browser is disabled', () => {
  const enabled = localAgentToolDefinitionsForModel(false, true).map((definition) => definition.function.name)
  const disabled = localAgentToolDefinitionsForModel(false, false).map((definition) => definition.function.name)
  assert.ok(enabled.includes('browser_navigate'))
  assert.ok(disabled.every((name) => !name.startsWith('browser_')))

  const section = buildLocalAgentToolPromptSection(false, false)
  assert.ok(!section.includes('browser_navigate:'))
  assert.ok(section.includes('read_file:'))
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

test('main-agent-only tools leave the request and the prompt together', () => {
  const withTitle = localAgentToolDefinitionsForModel(true, false, true, true, true).map((definition) => definition.function.name)
  const withoutTitle = localAgentToolDefinitionsForModel(true, false, true, true, false).map((definition) => definition.function.name)
  assert.ok(withTitle.includes('app_set_thread_title'))
  assert.ok(!withoutTitle.includes('app_set_thread_title'))
  assert.equal(withoutTitle.length, withTitle.length - 1)
  // 提示词里的工具规则必须同步消失，否则模型会去调一个不在 tools 里的工具。
  assert.ok(buildLocalAgentToolPromptSection(true, false, true, true, true).includes('app_set_thread_title:'))
  assert.ok(!buildLocalAgentToolPromptSection(true, false, true, true, false).includes('app_set_thread_title'))
})
