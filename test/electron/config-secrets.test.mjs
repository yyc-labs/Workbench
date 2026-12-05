import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { collectConfigSecrets, applyConfigSecrets, scrubConfigSecrets, collectClearedSecretKeys, CONFIG_SECRET_KEYS } = loadTsModule('src/core/electron/main/config-secrets.ts')

function buildConfig() {
  return {
    aiCommit: {
      enabled: true,
      apiKey: 'commit-key',
      profiles: [
        { id: 'p1', name: 'one', apiKey: 'profile-key-1' },
        { id: 'p2', name: 'two', apiKey: 'profile-key-2' },
      ],
    },
    codexProviderApiKeys: { 'win::native': { openai: 'codex-key' } },
    codexSettingsSnapshots: { 'win::native': { scope: {}, providerApiKeys: { openai: 'snapshot-key' }, configExists: true, config: {} } },
    codexGatewayBindings: {
      'win::native': { enabled: true, scopeKey: 'win::native', providerId: 'openai', directSnapshot: { scope: {}, providerApiKeys: { openai: 'binding-key' }, configExists: true, config: {} } },
    },
    aiGateway: {
      providers: [
        { id: 'pa', apiKey: 'gateway-key-a' },
        { id: 'pb', apiKey: 'gateway-key-b' },
      ],
      clientBindings: {
        claude: { backup: { createdAt: 'now', claudeConfig: { anthropicAuthToken: 'backup-token' }, codexSnapshot: { providerApiKeys: { openai: 'backup-codex-key' } } } },
      },
    },
    agentHooks: {
      token: 'hook-token',
      transcriptImport: { token: 'transcript-token' },
      feishu: { appSecret: 'feishu-secret', appId: 'app-id' },
    },
    claudeRuntimeProfiles: [
      { id: 'default', name: 'default', config: { anthropicAuthToken: 'claude-token', anthropicBaseUrl: 'https://api.deepseek.com/anthropic' } },
      { id: 'p-claude', name: 'other', config: { anthropicAuthToken: 'claude-token-2' }, gateway: { enabled: true, providerId: 'pa', directConfig: { anthropicAuthToken: 'claude-gateway-token' } } },
    ],
    localAgent: {
      models: [{ id: 'local-1', name: 'one', protocol: 'openai_chat', baseUrl: 'https://x/v1', apiKey: 'local-agent-key', model: 'm' }],
    },
  }
}

test('collectConfigSecrets keys secrets by stable identity, not array index', () => {
  const secrets = collectConfigSecrets(buildConfig())
  assert.equal(secrets[CONFIG_SECRET_KEYS.gatewayProviderApiKey('pa')], 'gateway-key-a')
  assert.equal(secrets[CONFIG_SECRET_KEYS.gatewayProviderApiKey('pb')], 'gateway-key-b')
  assert.equal(secrets[CONFIG_SECRET_KEYS.aiCommitProfileApiKey('p2')], 'profile-key-2')
  assert.equal(secrets[CONFIG_SECRET_KEYS.codexProviderApiKey('win::native', 'openai')], 'codex-key')
  assert.equal(secrets[CONFIG_SECRET_KEYS.codexSnapshotApiKey('win::native', 'openai')], 'snapshot-key')
  assert.equal(secrets[CONFIG_SECRET_KEYS.codexBindingApiKey('win::native', 'openai')], 'binding-key')
  assert.equal(secrets[CONFIG_SECRET_KEYS.gatewayClaudeBackupToken], 'backup-token')
  assert.equal(secrets[CONFIG_SECRET_KEYS.gatewayCodexBackupApiKey('openai')], 'backup-codex-key')
  assert.equal(secrets[CONFIG_SECRET_KEYS.agentHookGatewayToken], 'hook-token')
  assert.equal(secrets[CONFIG_SECRET_KEYS.agentHookTranscriptImportToken], 'transcript-token')
  assert.equal(secrets[CONFIG_SECRET_KEYS.agentHookFeishuAppSecret], 'feishu-secret')
  assert.equal(secrets[CONFIG_SECRET_KEYS.aiCommitApiKey], 'commit-key')
  // Claude 运行时 profile 与本地 Agent 模型里的密钥同样不能漏。
  assert.equal(secrets[CONFIG_SECRET_KEYS.claudeRuntimeProfileToken('default')], 'claude-token')
  assert.equal(secrets[CONFIG_SECRET_KEYS.claudeRuntimeProfileToken('p-claude')], 'claude-token-2')
  assert.equal(secrets[CONFIG_SECRET_KEYS.claudeRuntimeProfileGatewayToken('p-claude')], 'claude-gateway-token')
  assert.equal(secrets[CONFIG_SECRET_KEYS.localAgentModelApiKey('local-1')], 'local-agent-key')
})

test('a provider reorder never hands one provider the other key', () => {
  const config = buildConfig()
  const secrets = collectConfigSecrets(config)
  config.aiGateway.providers.reverse()
  applyConfigSecrets(config, secrets)
  const byId = Object.fromEntries(config.aiGateway.providers.map((provider) => [provider.id, provider.apiKey]))
  assert.deepEqual(byId, { pa: 'gateway-key-a', pb: 'gateway-key-b' })
})

test('scrubConfigSecrets strips every secret from the persisted copy without touching the source', () => {
  const config = buildConfig()
  const scrubbed = scrubConfigSecrets(config)

  assert.equal(config.aiCommit.apiKey, 'commit-key', 'source config must stay hydrated')
  assert.equal(scrubbed.aiCommit.apiKey, undefined)
  assert.equal(scrubbed.aiCommit.profiles[0].apiKey, undefined)
  assert.equal(scrubbed.codexProviderApiKeys['win::native'].openai, '')
  assert.equal(scrubbed.codexSettingsSnapshots['win::native'].providerApiKeys.openai, '')
  assert.equal(scrubbed.codexGatewayBindings['win::native'].directSnapshot.providerApiKeys.openai, '')
  assert.equal(scrubbed.aiGateway.providers[0].apiKey, undefined)
  assert.equal(scrubbed.aiGateway.clientBindings.claude.backup.claudeConfig.anthropicAuthToken, '')
  assert.equal(scrubbed.aiGateway.clientBindings.claude.backup.codexSnapshot.providerApiKeys.openai, '')
  assert.equal(scrubbed.agentHooks.token, undefined)
  assert.equal(scrubbed.agentHooks.transcriptImport.token, undefined)
  assert.equal(scrubbed.agentHooks.feishu.appSecret, undefined)
  assert.equal(scrubbed.claudeRuntimeProfiles[0].config.anthropicAuthToken, '')
  assert.equal(scrubbed.claudeRuntimeProfiles[1].config.anthropicAuthToken, '')
  assert.equal(scrubbed.claudeRuntimeProfiles[1].gateway.directConfig.anthropicAuthToken, '')
  assert.equal(scrubbed.localAgent.models[0].apiKey, undefined)

  // 非密钥字段必须原样保留。
  assert.equal(scrubbed.agentHooks.feishu.appId, 'app-id')
  assert.equal(scrubbed.aiCommit.enabled, true)
})

test('collect → scrub → apply is a lossless round trip', () => {
  const config = buildConfig()
  const secrets = collectConfigSecrets(config)
  const scrubbed = scrubConfigSecrets(config)
  applyConfigSecrets(scrubbed, secrets)
  assert.deepEqual(collapsed(scrubbed), collapsed(config))
})

test('collectConfigSecrets ignores empty and non-string values', () => {
  const secrets = collectConfigSecrets({ aiCommit: { apiKey: '' }, agentHooks: { token: undefined, feishu: { appSecret: 42 } } })
  assert.deepEqual(secrets, {})
})

test('collectClearedSecretKeys reports slots the user emptied', () => {
  const config = buildConfig()
  // 用户把 pa 的密钥清空（provider 本身还在——这才代表“用户主动移除密钥”）。
  config.aiGateway.providers[0].apiKey = ''
  config.agentHooks.feishu.appSecret = ''
  const cleared = collectClearedSecretKeys(config)
  assert.ok(cleared.includes(CONFIG_SECRET_KEYS.gatewayProviderApiKey('pa')))
  assert.ok(cleared.includes(CONFIG_SECRET_KEYS.agentHookFeishuAppSecret))
  // 仍然有值的字段不能算“已清空”，否则会把密钥一起删掉。
  assert.equal(cleared.includes(CONFIG_SECRET_KEYS.gatewayProviderApiKey('pb')), false)
  assert.equal(cleared.includes(CONFIG_SECRET_KEYS.aiCommitApiKey), false)
})

test('collectClearedSecretKeys stays quiet when whole containers are gone', () => {
  // 配置被重置成默认值时容器不在，不能把空值当成用户意图（否则会一次抹掉所有密钥）。
  assert.deepEqual(collectClearedSecretKeys({}), [])
  assert.deepEqual(collectClearedSecretKeys({ aiGateway: { providers: [] } }), [])
})

test('an existing container without a value counts as cleared (harmless when nothing is stored)', () => {
  // agentHooks 容器总是由 normalize 创建，所以“容器在、token 不在”就是“没有 token”；
  // 正常情况下库里有的值已经在 hydrate 时回填进内存，不会走到这里删除真实密钥。
  assert.deepEqual(collectClearedSecretKeys({ agentHooks: {} }), [CONFIG_SECRET_KEYS.agentHookGatewayToken])
})

test('cleared keys never overlap the secrets being written', () => {
  const config = buildConfig()
  config.aiGateway.providers[0].apiKey = ''
  const secrets = collectConfigSecrets(config)
  for (const key of collectClearedSecretKeys(config)) {
    assert.equal(Object.prototype.hasOwnProperty.call(secrets, key), false, `${key} 不能同时出现在待写入和待删除集合里`)
  }
})

test('scrubConfigSecrets is idempotent', () => {
  const once = scrubConfigSecrets(buildConfig())
  const twice = scrubConfigSecrets(once)
  assert.deepEqual(twice, once)
  // 清干净之后的配置再收集一次应该什么都不剩（写盘路径可以反复跑）。
  assert.deepEqual(collectConfigSecrets(once), {})
})

test('collect / apply 多轮往返稳定（不会逐次漂移）', () => {
  const config = buildConfig()
  const first = collectConfigSecrets(config)
  applyConfigSecrets(config, first)
  assert.deepEqual(collectConfigSecrets(config), first)
  applyConfigSecrets(config, collectConfigSecrets(config))
  assert.deepEqual(collectConfigSecrets(config), first)
})

/** 抹掉 updatedAt 之类的噪声字段，只比较密钥相关形状。 */
function collapsed(config) {
  return JSON.parse(JSON.stringify(config))
}
