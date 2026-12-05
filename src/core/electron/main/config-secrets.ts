import type { AppConfig } from '../../shared/types'

/**
 * config.json 里的密钥字段不允许明文落盘。
 *
 * 设计要点：
 * - 键用「稳定身份」而不是数组下标：用 provider / profile 的 id，避免数组重排后把 A 的
 *   密钥套到 B 上（那是最严重的一类错乱）。
 * - 收集 / 回填 / 清除三件事都在本模块以纯函数实现，便于测试；真正的加解密见
 *   secret-vault.ts（AES-256-GCM，机器+用户派生密钥），密文就写在 config.json 的 secretVault 里。
 */

/** 密钥键拼装：保持前缀稳定，便于排查和迁移。 */
export const CONFIG_SECRET_KEYS = {
  aiCommitApiKey: 'aiCommit.apiKey',
  aiCommitProfileApiKey: (profileId: string) => `aiCommit.profile.${profileId}.apiKey`,
  codexProviderApiKey: (scopeKey: string, providerId: string) => `codex.${scopeKey}.${providerId}`,
  codexSnapshotApiKey: (scopeKey: string, providerId: string) => `codex.snapshot.${scopeKey}.${providerId}`,
  codexBindingApiKey: (scopeKey: string, providerId: string) => `codex.binding.${scopeKey}.${providerId}`,
  gatewayProviderApiKey: (providerId: string) => `aiGateway.provider.${providerId}.apiKey`,
  gatewayClaudeBackupToken: 'aiGateway.claudeBackup.anthropicAuthToken',
  gatewayCodexBackupApiKey: (providerId: string) => `aiGateway.codexBackup.${providerId}.apiKey`,
  /** Claude 运行时 profile 自己的 auth token（每个 profile 一份完整 Claude 配置）。 */
  claudeRuntimeProfileToken: (profileId: string) => `claudeRuntimeProfile.${profileId}.anthropicAuthToken`,
  /** Legacy：profile 级 gateway 绑定里的直连 Claude 配置。 */
  claudeRuntimeProfileGatewayToken: (profileId: string) => `claudeRuntimeProfile.${profileId}.gatewayDirectToken`,
  localAgentModelApiKey: (modelId: string) => `localAgent.model.${modelId}.apiKey`,
  agentHookGatewayToken: 'agentHooks.gateway.token',
  agentHookTranscriptImportToken: 'agentHooks.transcriptImport.token',
  agentHookFeishuAppSecret: 'agentHooks.feishu.appSecret',
} as const

function put(target: Record<string, string>, key: string, value: unknown): void {
  if (typeof value === 'string' && value) target[key] = value
}

/** 收集当前配置里所有明文密钥。 */
export function collectConfigSecrets(config: AppConfig): Record<string, string> {
  const secrets: Record<string, string> = {}

  put(secrets, CONFIG_SECRET_KEYS.aiCommitApiKey, config.aiCommit?.apiKey)
  for (const profile of config.aiCommit?.profiles ?? []) {
    put(secrets, CONFIG_SECRET_KEYS.aiCommitProfileApiKey(profile.id), profile.apiKey)
  }

  for (const [scopeKey, providers] of Object.entries(config.codexProviderApiKeys ?? {})) {
    for (const [providerId, apiKey] of Object.entries(providers ?? {})) {
      put(secrets, CONFIG_SECRET_KEYS.codexProviderApiKey(scopeKey, providerId), apiKey)
    }
  }
  for (const [scopeKey, snapshot] of Object.entries(config.codexSettingsSnapshots ?? {})) {
    for (const [providerId, apiKey] of Object.entries(snapshot?.providerApiKeys ?? {})) {
      put(secrets, CONFIG_SECRET_KEYS.codexSnapshotApiKey(scopeKey, providerId), apiKey)
    }
  }
  for (const [scopeKey, binding] of Object.entries(config.codexGatewayBindings ?? {})) {
    for (const [providerId, apiKey] of Object.entries(binding?.directSnapshot?.providerApiKeys ?? {})) {
      put(secrets, CONFIG_SECRET_KEYS.codexBindingApiKey(scopeKey, providerId), apiKey)
    }
  }

  for (const provider of config.aiGateway?.providers ?? []) {
    put(secrets, CONFIG_SECRET_KEYS.gatewayProviderApiKey(provider.id), provider.apiKey)
  }
  const claudeBackup = config.aiGateway?.clientBindings?.claude?.backup
  put(secrets, CONFIG_SECRET_KEYS.gatewayClaudeBackupToken, claudeBackup?.claudeConfig?.anthropicAuthToken)
  for (const [providerId, apiKey] of Object.entries(claudeBackup?.codexSnapshot?.providerApiKeys ?? {})) {
    put(secrets, CONFIG_SECRET_KEYS.gatewayCodexBackupApiKey(providerId), apiKey)
  }

  put(secrets, CONFIG_SECRET_KEYS.agentHookGatewayToken, config.agentHooks?.token)
  put(secrets, CONFIG_SECRET_KEYS.agentHookTranscriptImportToken, config.agentHooks?.transcriptImport?.token)
  put(secrets, CONFIG_SECRET_KEYS.agentHookFeishuAppSecret, config.agentHooks?.feishu?.appSecret)

  for (const profile of config.claudeRuntimeProfiles ?? []) {
    put(secrets, CONFIG_SECRET_KEYS.claudeRuntimeProfileToken(profile.id), profile.config?.anthropicAuthToken)
    put(secrets, CONFIG_SECRET_KEYS.claudeRuntimeProfileGatewayToken(profile.id), profile.gateway?.directConfig?.anthropicAuthToken)
  }

  for (const model of config.localAgent?.models ?? []) {
    put(secrets, CONFIG_SECRET_KEYS.localAgentModelApiKey(model.id), model.apiKey)
  }

  return secrets
}

/**
 * 收集「配置里槽位还在、但值已被清空」的密钥键。
 *
 * 为什么需要：加密库是 merge 语义，靠 collectConfigSecrets 写不回去“删除”。
 * 用户在设置里把某个 API Key 清空后，如果只把空值写进 config.json，下次启动
 * hydrateConfigSecrets 又会把库里的旧值填回来——表现就是「密钥删不掉」。
 * 所以写盘时要把这些键从库里真正删掉。
 *
 * 判定保守：只有「容器还在」才算用户主动清空（例如 provider / profile / scope 仍然存在）。
 * 整个容器消失（配置被重置、provider 被删）不在此列，避免一次性抹掉所有密钥。
 */
export function collectClearedSecretKeys(config: AppConfig): string[] {
  const cleared: string[] = []
  const mark = (key: string, value: unknown): void => {
    if (typeof value !== 'string' || !value) cleared.push(key)
  }

  if (config.aiCommit) {
    mark(CONFIG_SECRET_KEYS.aiCommitApiKey, config.aiCommit.apiKey)
    for (const profile of config.aiCommit.profiles ?? []) {
      mark(CONFIG_SECRET_KEYS.aiCommitProfileApiKey(profile.id), profile.apiKey)
    }
  }

  for (const [scopeKey, providers] of Object.entries(config.codexProviderApiKeys ?? {})) {
    for (const [providerId, apiKey] of Object.entries(providers ?? {})) {
      mark(CONFIG_SECRET_KEYS.codexProviderApiKey(scopeKey, providerId), apiKey)
    }
  }
  for (const [scopeKey, snapshot] of Object.entries(config.codexSettingsSnapshots ?? {})) {
    for (const [providerId, apiKey] of Object.entries(snapshot?.providerApiKeys ?? {})) {
      mark(CONFIG_SECRET_KEYS.codexSnapshotApiKey(scopeKey, providerId), apiKey)
    }
  }
  for (const [scopeKey, binding] of Object.entries(config.codexGatewayBindings ?? {})) {
    for (const [providerId, apiKey] of Object.entries(binding?.directSnapshot?.providerApiKeys ?? {})) {
      mark(CONFIG_SECRET_KEYS.codexBindingApiKey(scopeKey, providerId), apiKey)
    }
  }

  for (const provider of config.aiGateway?.providers ?? []) {
    mark(CONFIG_SECRET_KEYS.gatewayProviderApiKey(provider.id), provider.apiKey)
  }
  const claudeBackup = config.aiGateway?.clientBindings?.claude?.backup
  if (claudeBackup?.claudeConfig) {
    mark(CONFIG_SECRET_KEYS.gatewayClaudeBackupToken, claudeBackup.claudeConfig.anthropicAuthToken)
  }
  for (const [providerId, apiKey] of Object.entries(claudeBackup?.codexSnapshot?.providerApiKeys ?? {})) {
    mark(CONFIG_SECRET_KEYS.gatewayCodexBackupApiKey(providerId), apiKey)
  }

  if (config.agentHooks) {
    mark(CONFIG_SECRET_KEYS.agentHookGatewayToken, config.agentHooks.token)
    if (config.agentHooks.transcriptImport) {
      mark(CONFIG_SECRET_KEYS.agentHookTranscriptImportToken, config.agentHooks.transcriptImport.token)
    }
    if (config.agentHooks.feishu) {
      mark(CONFIG_SECRET_KEYS.agentHookFeishuAppSecret, config.agentHooks.feishu.appSecret)
    }
  }

  for (const profile of config.claudeRuntimeProfiles ?? []) {
    if (profile.config) mark(CONFIG_SECRET_KEYS.claudeRuntimeProfileToken(profile.id), profile.config.anthropicAuthToken)
    if (profile.gateway?.directConfig) {
      mark(CONFIG_SECRET_KEYS.claudeRuntimeProfileGatewayToken(profile.id), profile.gateway.directConfig.anthropicAuthToken)
    }
  }

  for (const model of config.localAgent?.models ?? []) {
    mark(CONFIG_SECRET_KEYS.localAgentModelApiKey(model.id), model.apiKey)
  }

  return cleared
}

/**
 * 把已解密的密钥回填进配置（就地修改；调用方传入的通常是 loadConfig 的 cachedConfig）。
 * 密钥库里的值优先：它才是唯一可信来源，config.json 里的残留（旧版本明文）只是备份。
 */
export function applyConfigSecrets(config: AppConfig, secrets: Record<string, string>): void {
  const take = (key: string): string | undefined => (Object.hasOwn(secrets, key) ? secrets[key] : undefined)

  const aiCommitKey = take(CONFIG_SECRET_KEYS.aiCommitApiKey)
  if (config.aiCommit && aiCommitKey) config.aiCommit.apiKey = aiCommitKey
  for (const profile of config.aiCommit?.profiles ?? []) {
    const value = take(CONFIG_SECRET_KEYS.aiCommitProfileApiKey(profile.id))
    if (value) profile.apiKey = value
  }

  for (const [scopeKey, providers] of Object.entries(config.codexProviderApiKeys ?? {})) {
    for (const providerId of Object.keys(providers ?? {})) {
      const value = take(CONFIG_SECRET_KEYS.codexProviderApiKey(scopeKey, providerId))
      if (value) providers[providerId] = value
    }
  }
  for (const [scopeKey, snapshot] of Object.entries(config.codexSettingsSnapshots ?? {})) {
    if (!snapshot?.providerApiKeys) continue
    for (const providerId of Object.keys(snapshot.providerApiKeys)) {
      const value = take(CONFIG_SECRET_KEYS.codexSnapshotApiKey(scopeKey, providerId))
      if (value) snapshot.providerApiKeys[providerId] = value
    }
  }
  for (const [scopeKey, binding] of Object.entries(config.codexGatewayBindings ?? {})) {
    const providerApiKeys = binding?.directSnapshot?.providerApiKeys
    if (!providerApiKeys) continue
    for (const providerId of Object.keys(providerApiKeys)) {
      const value = take(CONFIG_SECRET_KEYS.codexBindingApiKey(scopeKey, providerId))
      if (value) providerApiKeys[providerId] = value
    }
  }

  for (const provider of config.aiGateway?.providers ?? []) {
    const value = take(CONFIG_SECRET_KEYS.gatewayProviderApiKey(provider.id))
    if (value) provider.apiKey = value
  }
  const claudeBackup = config.aiGateway?.clientBindings?.claude?.backup
  const backupToken = take(CONFIG_SECRET_KEYS.gatewayClaudeBackupToken)
  if (claudeBackup?.claudeConfig && backupToken) claudeBackup.claudeConfig.anthropicAuthToken = backupToken
  const codexBackupKeys = claudeBackup?.codexSnapshot?.providerApiKeys
  if (codexBackupKeys) {
    for (const providerId of Object.keys(codexBackupKeys)) {
      const value = take(CONFIG_SECRET_KEYS.gatewayCodexBackupApiKey(providerId))
      if (value) codexBackupKeys[providerId] = value
    }
  }

  const gatewayToken = take(CONFIG_SECRET_KEYS.agentHookGatewayToken)
  if (config.agentHooks && gatewayToken) config.agentHooks.token = gatewayToken
  const transcriptToken = take(CONFIG_SECRET_KEYS.agentHookTranscriptImportToken)
  if (config.agentHooks?.transcriptImport && transcriptToken) config.agentHooks.transcriptImport.token = transcriptToken
  const feishuSecret = take(CONFIG_SECRET_KEYS.agentHookFeishuAppSecret)
  if (config.agentHooks?.feishu && feishuSecret) config.agentHooks.feishu.appSecret = feishuSecret

  for (const profile of config.claudeRuntimeProfiles ?? []) {
    const token = take(CONFIG_SECRET_KEYS.claudeRuntimeProfileToken(profile.id))
    if (profile.config && token) profile.config.anthropicAuthToken = token
    const gatewayValue = take(CONFIG_SECRET_KEYS.claudeRuntimeProfileGatewayToken(profile.id))
    if (profile.gateway?.directConfig && gatewayValue) profile.gateway.directConfig.anthropicAuthToken = gatewayValue
  }

  for (const model of config.localAgent?.models ?? []) {
    const value = take(CONFIG_SECRET_KEYS.localAgentModelApiKey(model.id))
    if (value) model.apiKey = value
  }
}

/**
 * 返回一份「可以直接落盘」的配置副本：所有密钥字段被清空。
 * 纯函数，不改动入参；真正在写盘前调用（见 config.ts 的序列化钩子）。
 */
export function scrubConfigSecrets(config: AppConfig): AppConfig {
  const cloned = structuredClone(config)

  if (cloned.aiCommit) {
    delete cloned.aiCommit.apiKey
    for (const profile of cloned.aiCommit.profiles ?? []) delete profile.apiKey
  }

  for (const providers of Object.values(cloned.codexProviderApiKeys ?? {})) {
    for (const providerId of Object.keys(providers ?? {})) providers[providerId] = ''
  }
  for (const snapshot of Object.values(cloned.codexSettingsSnapshots ?? {})) {
    const providerApiKeys = snapshot?.providerApiKeys
    if (!providerApiKeys) continue
    for (const providerId of Object.keys(providerApiKeys)) providerApiKeys[providerId] = ''
  }
  for (const binding of Object.values(cloned.codexGatewayBindings ?? {})) {
    const providerApiKeys = binding?.directSnapshot?.providerApiKeys
    if (!providerApiKeys) continue
    for (const providerId of Object.keys(providerApiKeys)) providerApiKeys[providerId] = ''
  }

  for (const provider of cloned.aiGateway?.providers ?? []) delete provider.apiKey
  const claudeBackup = cloned.aiGateway?.clientBindings?.claude?.backup
  if (claudeBackup?.claudeConfig) claudeBackup.claudeConfig.anthropicAuthToken = ''
  const codexBackupKeys = claudeBackup?.codexSnapshot?.providerApiKeys
  if (codexBackupKeys) {
    for (const providerId of Object.keys(codexBackupKeys)) codexBackupKeys[providerId] = ''
  }

  if (cloned.agentHooks) {
    delete cloned.agentHooks.token
    if (cloned.agentHooks.transcriptImport) delete cloned.agentHooks.transcriptImport.token
    if (cloned.agentHooks.feishu) delete cloned.agentHooks.feishu.appSecret
  }

  for (const profile of cloned.claudeRuntimeProfiles ?? []) {
    if (profile.config) profile.config.anthropicAuthToken = ''
    if (profile.gateway?.directConfig) profile.gateway.directConfig.anthropicAuthToken = ''
  }

  for (const model of cloned.localAgent?.models ?? []) delete model.apiKey

  return cloned
}
