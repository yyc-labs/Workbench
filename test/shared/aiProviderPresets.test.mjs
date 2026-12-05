import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { BUILTIN_AI_PROVIDER_PRESETS, createAiProviderPresetId, getAiProviderPresetDefaultModel, isBuiltinAiProviderPresetId, listAiProviderPresets, mergeAiProviderPreset, normalizeAiProviderPresets, removeAiProviderPreset } =
  loadTsModule('src/core/shared/aiProviderPresets.ts')

test('normalizeAiProviderPresets trims user presets, dedupes models and never lets built-in ids in', () => {
  const normalized = normalizeAiProviderPresets([
    { id: 'preset-a', name: ' My DeepSeek ', protocol: 'openai_chat', baseUrl: ' https://api.deepseek.com ', models: ['deepseek-chat', 'deepseek-chat', ' deepseek-reasoner '] },
    { id: 'builtin:openai', name: 'Fake OpenAI', protocol: 'openai_chat', baseUrl: 'https://evil.example.com' },
    { id: 'preset-a', name: 'Duplicate id' },
    { name: 'No id provider' },
    { id: 'preset-x', name: '   ' },
    null,
  ])

  assert.equal(normalized.length, 2)
  assert.equal(normalized[0].name, 'My DeepSeek')
  assert.equal(normalized[0].baseUrl, 'https://api.deepseek.com')
  assert.deepEqual(normalized[0].models, ['deepseek-chat', 'deepseek-reasoner'])
  assert.equal(normalized[0].builtin, false)

  assert.equal(normalized[1].id, 'preset-no-id-provider')
  assert.equal(normalized[1].protocol, 'openai_chat')
  assert.deepEqual(normalized[1].models, [])
})

test('normalizeAiProviderPresets falls back to openai_chat for unknown protocols', () => {
  const normalized = normalizeAiProviderPresets([{ id: 'preset-p', name: 'P', protocol: 'grpc', baseUrl: 'https://p.example.com', models: 'm1, m2\nm3' }])

  assert.equal(normalized[0].protocol, 'openai_chat')
  assert.deepEqual(normalized[0].models, ['m1', 'm2', 'm3'])
})

test('listAiProviderPresets puts saved presets first and keeps every built-in entry complete', () => {
  const list = listAiProviderPresets([{ id: 'preset-mine', name: 'Mine', protocol: 'anthropic_messages', baseUrl: 'https://mine.example.com', models: ['m1', 'm2'] }])

  assert.equal(list[0].id, 'preset-mine')
  assert.equal(list.length, 1 + BUILTIN_AI_PROVIDER_PRESETS.length)
  assert.equal(getAiProviderPresetDefaultModel(list[0]), 'm1')
  assert.equal(getAiProviderPresetDefaultModel(undefined), '')
  assert.ok(list.every((preset) => preset.id && preset.name && preset.baseUrl && preset.protocol))
  assert.equal(list.filter((preset) => preset.builtin).length, BUILTIN_AI_PROVIDER_PRESETS.length)
  assert.ok(isBuiltinAiProviderPresetId('builtin:openai'))
  assert.equal(isBuiltinAiProviderPresetId('preset-mine'), false)
})

test('mergeAiProviderPreset overwrites by id, appends new presets and refuses built-in ids', () => {
  const base = [{ id: 'preset-a', name: 'A', protocol: 'openai_chat', baseUrl: 'https://a.example.com', models: ['a1'] }]

  const overwritten = mergeAiProviderPreset(base, { id: 'preset-a', name: 'A2', protocol: 'openai_chat', baseUrl: 'https://a2.example.com', models: ['a2'] })
  assert.equal(overwritten.length, 1)
  assert.equal(overwritten[0].name, 'A2')
  assert.deepEqual(overwritten[0].models, ['a2'])

  const appended = mergeAiProviderPreset(base, { id: 'preset-b', name: 'B', protocol: 'openai_responses', baseUrl: 'https://b.example.com', models: [] })
  assert.deepEqual(
    appended.map((preset) => preset.id),
    ['preset-a', 'preset-b'],
  )

  const guarded = mergeAiProviderPreset(base, { id: 'builtin:openai', name: 'X', protocol: 'openai_chat', baseUrl: 'https://x.example.com', models: [] })
  assert.equal(guarded.length, 1)

  assert.deepEqual(
    removeAiProviderPreset(appended, 'preset-a').map((preset) => preset.id),
    ['preset-b'],
  )
})

test('createAiProviderPresetId stays outside the built-in namespace', () => {
  const id = createAiProviderPresetId('My Gateway 1', 1700000000000)

  assert.ok(id.startsWith('preset-my-gateway-1-'))
  assert.equal(isBuiltinAiProviderPresetId(id), false)
  assert.notEqual(createAiProviderPresetId('same'), createAiProviderPresetId('same'))
})