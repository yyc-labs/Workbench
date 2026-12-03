import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { LOCAL_AGENT_TOOL_DEFINITIONS, LOCAL_AGENT_TOOL_SPECS, buildLocalAgentToolPromptSection, localAgentToolDefinitionsForModel } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')
const { LOCAL_AGENT_TOOL_DESCRIPTORS } = loadTsModule('src/core/shared/localAgent/types.ts')
const { localAgentMessages } = loadTsModule('src/core/renderer/i18n/messages/localAgent.ts')

test('tool specs have unique names and every app tool is registered', () => {
  const names = LOCAL_AGENT_TOOL_SPECS.map((spec) => spec.name)
  assert.equal(new Set(names).size, names.length)
  for (const name of ['list_files', 'read_file', 'read_image', 'search_text', 'write_file', 'replace_in_file', 'run_command', 'ask_user', 'app_git_diff', 'app_read_requirement', 'app_search_transcripts', 'app_list_run_tasks', 'app_start_run_task', 'app_stop_run_task', 'app_get_run_task_output']) {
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
  const section = buildLocalAgentToolPromptSection(true)
  for (const spec of LOCAL_AGENT_TOOL_SPECS) {
    if (!spec.promptNotes?.length) continue
    assert.ok(section.includes(`${spec.name}:`), `prompt section missing ${spec.name}`)
    for (const note of spec.promptNotes) assert.ok(section.includes(note), `prompt section missing note for ${spec.name}`)
  }
  assert.ok(section.includes('app_git_diff:'))
  assert.ok(section.includes('app_search_transcripts:'))
})

test('vision-only tools are filtered out for models without vision', () => {
  const withVision = localAgentToolDefinitionsForModel(true).map((definition) => definition.function.name)
  const withoutVision = localAgentToolDefinitionsForModel(false).map((definition) => definition.function.name)
  assert.ok(withVision.includes('read_image'))
  assert.ok(!withoutVision.includes('read_image'))
  assert.equal(withoutVision.length, withVision.length - 1)

  const sectionWithoutVision = buildLocalAgentToolPromptSection(false)
  assert.ok(!sectionWithoutVision.includes('read_image:'))
  assert.ok(sectionWithoutVision.includes('read_file:'))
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
