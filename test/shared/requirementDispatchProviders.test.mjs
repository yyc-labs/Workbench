import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { REQUIREMENT_DISPATCH_PROVIDERS, REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER, buildRequirementDispatchProfile, resolveRequirementDispatchProvider } = loadTsModule('src/core/shared/requirement/requirementDispatchProviders.ts')

test('catalog covers the agreed providers and excludes bl', () => {
  const ids = REQUIREMENT_DISPATCH_PROVIDERS.map((provider) => provider.id)
  assert.deepEqual(ids, ['claude', 'codebuddy', 'codex', 'qodercli', 'qodercli-cn', 'grok', 'opencode'])
  assert.ok(!ids.includes('bl'))
})

test('every provider template injects the prompt exactly once', () => {
  for (const provider of REQUIREMENT_DISPATCH_PROVIDERS) {
    const hits = provider.args.filter((arg) => arg === REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER)
    assert.equal(hits.length, 1, `${provider.id} should carry exactly one prompt placeholder`)
  }
})

test('resolver matches id or binary case-insensitively, only for the whole string', () => {
  assert.equal(resolveRequirementDispatchProvider('codebuddy')?.id, 'codebuddy')
  assert.equal(resolveRequirementDispatchProvider(' Codex ')?.id, 'codex')
  assert.equal(resolveRequirementDispatchProvider('opencode')?.binary, 'opencode')
  // 带 flag 的长命令不是 provider，落回自定义配置档链路
  assert.equal(resolveRequirementDispatchProvider(`claude --settings '{"ultracode": true}'`), null)
  assert.equal(resolveRequirementDispatchProvider(''), null)
  assert.equal(resolveRequirementDispatchProvider(null), null)
})

test('dispatch profile fills the placeholder and keeps other args in order', () => {
  const provider = resolveRequirementDispatchProvider('codex')
  const profile = buildRequirementDispatchProfile(provider, '读需求文件并实现')
  assert.equal(profile.command, 'codex')
  assert.deepEqual(profile.args, ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', '读需求文件并实现'])
  assert.equal(profile.kind, 'native')
  assert.equal(profile.passProjectPath, false)

  const opencode = buildRequirementDispatchProfile(resolveRequirementDispatchProvider('opencode'), 'p')
  assert.deepEqual(opencode.args, ['run', 'p'])
})
