import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { pickRequirementAgentProfile, resolveRequirementCliTarget, resolveRequirementModelCredentials, resolveRequirementModelTarget } = loadTsModule('src/core/shared/requirement/requirementSources.ts')

const profiles = [
  { id: 'native-claude', name: 'Claude', kind: 'native', cli: 'claude', command: 'claude' },
  { id: 'native-codex', name: 'Codex', kind: 'native', cli: 'codex', command: 'codex', mode: 'windows-wsl' },
]

test('resolveRequirementModelCredentials 命中 active profile，并退回顶层字段', () => {
  const active = resolveRequirementModelCredentials({
    activeProfileId: 'p2',
    apiBaseUrl: 'https://fallback.example/v1/',
    apiKey: 'top-key',
    model: 'top-model',
    profiles: [
      { id: 'p1', name: 'First', apiBaseUrl: 'https://one.example/v1', apiKey: 'k1', model: 'm1' },
      { id: 'p2', name: 'Second', apiBaseUrl: 'https://two.example/v1/', apiKey: ' k2 ', model: ' m2 ' },
    ],
  })
  assert.deepEqual(active, { apiKey: 'k2', baseUrl: 'https://two.example/v1', configured: true, model: 'm2', profileName: 'Second' })

  // activeProfileId 指向不存在的 profile 时退回首个，而不是退回顶层字段
  const first = resolveRequirementModelCredentials({ activeProfileId: 'missing', apiBaseUrl: 'https://top.example/v1', model: 'top-model', profiles: [{ id: 'p1', name: 'First', apiBaseUrl: 'https://one.example/v1', model: 'm1' }] })
  assert.equal(first.model, 'm1')
  assert.equal(first.baseUrl, 'https://one.example/v1')

  // 完全没有 profiles 时才用顶层字段
  const legacy = resolveRequirementModelCredentials({ apiBaseUrl: 'https://top.example/v1', model: 'top-model' })
  assert.equal(legacy.model, 'top-model')
  assert.equal(legacy.configured, true)
})

test('缺 Base URL 或模型名即视为未配置（胶囊要能解释生成失败）', () => {
  assert.equal(resolveRequirementModelCredentials({ profiles: [{ id: 'p1', name: 'First', apiBaseUrl: 'https://one.example/v1', model: '' }] }).configured, false)
  assert.equal(resolveRequirementModelCredentials({ profiles: [{ id: 'p1', name: 'First', apiBaseUrl: '', model: 'm1' }] }).configured, false)
  assert.equal(resolveRequirementModelCredentials(undefined).configured, false)
})

test('resolveRequirementModelTarget 给胶囊短文案与脱敏补充，绝不带 apiKey', () => {
  const target = resolveRequirementModelTarget({
    activeProfileId: 'p1',
    profiles: [{ id: 'p1', name: 'Default OpenAI', apiBaseUrl: 'https://api.openai.com/v1', apiKey: 'sk-secret', model: 'gpt-4o-mini' }],
  })
  assert.deepEqual(target, { configured: true, detail: 'Default OpenAI · api.openai.com', value: 'gpt-4o-mini' })
  assert.equal(JSON.stringify(target).includes('sk-secret'), false)

  // profile 名与模型名同名时不重复一遍
  assert.equal(resolveRequirementModelTarget({ profiles: [{ id: 'p1', name: 'gpt-4o', apiBaseUrl: 'https://x.example/v1', model: 'gpt-4o' }] }).detail, 'x.example')
})

test('pickRequirementAgentProfile 按 id / command / cli / name 匹配，忽略大小写', () => {
  assert.equal(pickRequirementAgentProfile(profiles, 'CODEX').id, 'native-codex')
  assert.equal(pickRequirementAgentProfile(profiles, 'codex').id, 'native-codex')
  assert.equal(pickRequirementAgentProfile(profiles, 'Codex').id, 'native-codex')
  assert.equal(pickRequirementAgentProfile(profiles, 'native-claude').id, 'native-claude')

  // 指定不存在的 Agent 退回首个可用 profile；空列表用内置默认
  assert.equal(pickRequirementAgentProfile(profiles, 'nope').id, 'native-claude')
  assert.equal(pickRequirementAgentProfile([], undefined).command, 'claude')
})

test('resolveRequirementCliTarget 命令上胶囊，profile 名与执行模式进补充', () => {
  // 'Codex' 与命令 codex 等价，不再重复；非 inherit 的执行模式要露出来
  const codex = resolveRequirementCliTarget(profiles, 'codex')
  assert.deepEqual(codex, { configured: true, detail: 'windows-wsl', value: 'codex' })

  // profile 名与命令等价时不重复；inherit 不算额外信息
  const claude = resolveRequirementCliTarget(profiles, 'claude')
  assert.deepEqual(claude, { configured: true, detail: '', value: 'claude' })

  assert.equal(resolveRequirementCliTarget([], 'nope').configured, true)
  // 没有 command 的自定义 profile 仍按内置默认落到 claude（与主进程 spawn 的取值一致）
  assert.deepEqual(resolveRequirementCliTarget([{ id: 'x', name: '空壳', kind: 'custom' }], undefined), { configured: true, detail: '空壳', value: 'claude' })
})
