import { type AiProviderPreset, createAiProviderPresetId, getAiProviderPresetDefaultModel, normalizeAiProviderPresetModels } from '../../../../shared/aiProviderPresets'
import type { LocalAgentConfig, LocalAgentModelConfig } from '../../../../shared/localAgent/types'
import type { AiCommitConfig, AiGatewayConfig, AiGatewayUpstreamProtocol, ClaudeRuntimeProfile, CodexSettingsInput, CodexSettingsSnapshot } from '../../../../shared/types'

export type HubProtocol = 'openai_chat' | 'openai_responses' | 'anthropic_messages'

export type HubTarget = 'gateway' | 'claude' | 'codex' | 'local-agent' | 'ai-commit'

export const HUB_TARGETS: HubTarget[] = ['gateway', 'claude', 'codex', 'local-agent', 'ai-commit']

/** 新建供应商时默认勾选的下发目标：网关与本地 Agent 能直接复用同一份连接信息。 */
export const DEFAULT_HUB_TARGETS: HubTarget[] = ['gateway', 'local-agent']

export type HubProvider = {
  key: string
  target: HubTarget
  id: string
  name: string
  protocol: string
  baseUrl: string
  model: string
  hasKey: boolean
  deletable: boolean
  apiKey?: string
  apiKeyEnv?: string
}

export type HubDraft = {
  target: HubTarget | null
  id: string
  name: string
  protocol: HubProtocol
  baseUrl: string
  apiKey: string
  model: string
  targets: HubTarget[]
}

export function createEmptyDraft(): HubDraft {
  return { target: null, id: '', name: '', protocol: 'openai_chat', baseUrl: '', apiKey: '', model: '', targets: [...DEFAULT_HUB_TARGETS] }
}

/** 从供应商预设生成一份全新草稿（新建 Provider）；密钥始终留空由用户补。 */
export function createDraftFromAiProviderPreset(preset: AiProviderPreset, targets: HubTarget[] = DEFAULT_HUB_TARGETS): HubDraft {
  return {
    target: null,
    id: '',
    name: preset.name,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    apiKey: '',
    model: getAiProviderPresetDefaultModel(preset),
    targets: [...targets],
  }
}

/** 把已有草稿对齐到某个预设：保留名称以外的目标选择与密钥输入。 */
export function applyAiProviderPresetToDraft(draft: HubDraft, preset: AiProviderPreset): HubDraft {
  return {
    ...draft,
    name: preset.name,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    model: getAiProviderPresetDefaultModel(preset),
    apiKey: '',
  }
}

/** 「存为供应商」：只存协议 / Base URL / 模型名，绝不把密钥写进预设。 */
export function buildAiProviderPresetFromDraft(draft: HubDraft, existing?: AiProviderPreset): AiProviderPreset {
  const name = draft.name.trim()
  return {
    id: existing?.id ?? createAiProviderPresetId(name || 'provider'),
    name,
    protocol: draft.protocol,
    baseUrl: draft.baseUrl.trim(),
    models: normalizeAiProviderPresetModels([draft.model, ...(existing?.models ?? [])]),
    apiKeyEnv: existing?.apiKeyEnv,
    docsUrl: existing?.docsUrl,
    builtin: false,
  }
}

function normalizeProtocol(protocol: string | undefined): string {
  return protocol || ''
}

export function collectHubProviders({ gateway, claudeProfiles, codexSnapshot, localAgent, aiCommit }: { gateway: AiGatewayConfig | null; claudeProfiles: ClaudeRuntimeProfile[]; codexSnapshot: CodexSettingsSnapshot | null; localAgent: LocalAgentConfig | null; aiCommit: AiCommitConfig | undefined }): HubProvider[] {
  const providers: HubProvider[] = []

  for (const provider of gateway?.providers ?? []) {
    providers.push({
      key: `gateway:${provider.id}`,
      target: 'gateway',
      id: provider.id,
      name: provider.name,
      protocol: normalizeProtocol(provider.protocol),
      baseUrl: provider.baseUrl,
      model: Object.values(provider.modelMap ?? {})[0] || Object.keys(provider.modelMap ?? {})[0] || '',
      hasKey: Boolean(provider.apiKey || provider.apiKeyEnv),
      deletable: (gateway?.providers.length ?? 0) > 1,
      apiKey: provider.apiKey,
      apiKeyEnv: provider.apiKeyEnv,
    })
  }

  for (const profile of claudeProfiles) {
    providers.push({
      key: `claude:${profile.id}`,
      target: 'claude',
      id: profile.id,
      name: profile.name,
      protocol: 'anthropic_messages',
      baseUrl: profile.config?.anthropicBaseUrl ?? '',
      model: profile.config?.anthropicModel ?? '',
      hasKey: Boolean(profile.config?.anthropicAuthToken),
      deletable: claudeProfiles.length > 1,
      apiKey: profile.config?.anthropicAuthToken,
    })
  }

  for (const [name, provider] of Object.entries(codexSnapshot?.config.modelProviders ?? {})) {
    providers.push({
      key: `codex:${name}`,
      target: 'codex',
      id: name,
      name: provider.name || name,
      protocol: provider.wireApi === 'anthropic' ? 'anthropic_messages' : `openai_${provider.wireApi || 'responses'}`,
      baseUrl: provider.baseUrl,
      model: provider.model,
      hasKey: Boolean(codexSnapshot?.providerApiKeys?.[provider.envKey] || codexSnapshot?.providerApiKeys?.[name]),
      deletable: true,
      apiKey: codexSnapshot?.providerApiKeys?.[provider.envKey] || codexSnapshot?.providerApiKeys?.[name],
    })
  }

  for (const model of localAgent?.models ?? []) {
    providers.push({
      key: `local-agent:${model.id}`,
      target: 'local-agent',
      id: model.id,
      name: model.name || model.model,
      protocol: normalizeProtocol(model.protocol),
      baseUrl: model.baseUrl,
      model: model.model,
      hasKey: Boolean(model.apiKey || model.apiKeyEnv),
      deletable: true,
      apiKey: model.apiKey,
      apiKeyEnv: model.apiKeyEnv,
    })
  }

  if (aiCommit?.apiBaseUrl || aiCommit?.model) {
    providers.push({
      key: 'ai-commit:current',
      target: 'ai-commit',
      id: 'ai-commit',
      name: 'AI Commit',
      protocol: '',
      baseUrl: aiCommit.apiBaseUrl ?? '',
      model: aiCommit.model ?? '',
      hasKey: Boolean(aiCommit.apiKey),
      deletable: false,
      apiKey: aiCommit.apiKey,
    })
  }

  return providers
}

function protocolForLocalAgent(protocol: HubProtocol): LocalAgentModelConfig['protocol'] {
  return protocol
}

function protocolForGateway(protocol: HubProtocol): AiGatewayUpstreamProtocol {
  return protocol
}

function wireApiForCodex(protocol: HubProtocol): string {
  if (protocol === 'anthropic_messages') return 'anthropic'
  if (protocol === 'openai_chat') return 'chat'
  return 'responses'
}

export function upsertGatewayProvider(gateway: AiGatewayConfig, draft: HubDraft): AiGatewayConfig {
  const existing = gateway.providers.find((provider) => provider.id === draft.id)
  const id = draft.id || `hub-${Date.now().toString(36)}`
  const nextProvider = {
    ...(existing ?? { enabled: true }),
    id,
    name: draft.name || id,
    baseUrl: draft.baseUrl,
    protocol: protocolForGateway(draft.protocol),
    apiKey: draft.apiKey || existing?.apiKey,
    apiKeyEnv: draft.apiKey ? undefined : existing?.apiKeyEnv,
  } as AiGatewayConfig['providers'][number]
  const providers = existing ? gateway.providers.map((provider) => (provider.id === existing.id ? nextProvider : provider)) : [...gateway.providers, nextProvider]
  return { ...gateway, providers, activeProviderId: gateway.activeProviderId || id }
}

export function upsertClaudeProfile(profiles: ClaudeRuntimeProfile[], draft: HubDraft): { profiles: ClaudeRuntimeProfile[]; activeProfileId: string } {
  const existing = profiles.find((profile) => profile.id === draft.id)
  const id = draft.id || `hub-${Date.now().toString(36)}`
  const baseConfig = existing?.config ?? {
    anthropicBaseUrl: '',
    anthropicAuthToken: '',
    anthropicModel: '',
    anthropicDefaultOpusModel: '',
    anthropicDefaultSonnetModel: '',
    anthropicDefaultHaikuModel: '',
    claudeCodeSubagentModel: '',
  }
  const nextProfile: ClaudeRuntimeProfile = {
    id,
    name: draft.name || id,
    config: {
      ...baseConfig,
      anthropicBaseUrl: draft.baseUrl,
      anthropicAuthToken: draft.apiKey || baseConfig.anthropicAuthToken,
      anthropicModel: draft.model || baseConfig.anthropicModel,
      anthropicDefaultOpusModel: baseConfig.anthropicDefaultOpusModel || draft.model,
      anthropicDefaultSonnetModel: baseConfig.anthropicDefaultSonnetModel || draft.model,
      anthropicDefaultHaikuModel: baseConfig.anthropicDefaultHaikuModel || draft.model,
      claudeCodeSubagentModel: baseConfig.claudeCodeSubagentModel || draft.model,
    },
    gateway: existing?.gateway,
  }
  const profilesNext = existing ? profiles.map((profile) => (profile.id === existing.id ? nextProfile : profile)) : [...profiles, nextProfile]
  return { profiles: profilesNext, activeProfileId: profilesNext[0]?.id ?? id }
}

export function upsertLocalAgentModel(localAgent: LocalAgentConfig, draft: HubDraft): LocalAgentConfig {
  const existing = localAgent.models.find((model) => model.id === draft.id)
  const id = draft.id || `hub-${Date.now().toString(36)}`
  const nextModel: LocalAgentModelConfig = {
    id,
    name: draft.name || id,
    protocol: protocolForLocalAgent(draft.protocol),
    baseUrl: draft.baseUrl,
    apiKey: draft.apiKey || existing?.apiKey,
    apiKeyEnv: draft.apiKey ? undefined : existing?.apiKeyEnv,
    model: draft.model,
    temperature: existing?.temperature,
    maxTokens: existing?.maxTokens,
    extendedThinking: existing?.extendedThinking,
    supportsVision: existing?.supportsVision,
    upstreamTools: existing?.upstreamTools,
    contextWindow: existing?.contextWindow,
    // 计费参数只在「本地 Agent」的模型编辑里维护，模型中心改写连接信息时不能把它清掉。
    pricing: existing?.pricing,
    source: existing?.source ?? 'manual',
    importedFrom: existing?.importedFrom,
    enabled: existing?.enabled !== false,
  }
  const models = existing ? localAgent.models.map((model) => (model.id === existing.id ? nextModel : model)) : [...localAgent.models, nextModel]
  return { ...localAgent, models, activeModelId: localAgent.activeModelId || id }
}

export function upsertCodexProvider(snapshot: CodexSettingsSnapshot, draft: HubDraft): CodexSettingsInput {
  const providers = { ...snapshot.config.modelProviders }
  const existingKey = draft.id && providers[draft.id] ? draft.id : (Object.keys(providers).find((key) => providers[key]?.name === draft.name) ?? '')
  const nameKey = draft.id || draft.name || `hub-${Date.now().toString(36)}`
  const existing = existingKey ? providers[existingKey] : undefined
  const envKey = existing?.envKey || `HUB_${nameKey.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
  providers[nameKey] = {
    name: draft.name || nameKey,
    model: draft.model || existing?.model || '',
    baseUrl: draft.baseUrl,
    wireApi: wireApiForCodex(draft.protocol),
    requiresOpenaiAuth: draft.protocol === 'anthropic_messages' ? false : (existing?.requiresOpenaiAuth ?? true),
    envKey,
  }
  if (existingKey && existingKey !== nameKey) delete providers[existingKey]
  const providerApiKeys = { ...snapshot.providerApiKeys }
  if (draft.apiKey) providerApiKeys[envKey] = draft.apiKey
  return { providerApiKeys, config: { ...snapshot.config, modelProviders: providers } }
}

export function buildAiCommitPatch(aiCommit: AiCommitConfig | undefined, draft: HubDraft): AiCommitConfig {
  return {
    ...(aiCommit ?? {}),
    enabled: aiCommit?.enabled ?? true,
    apiBaseUrl: draft.baseUrl,
    apiKey: draft.apiKey || aiCommit?.apiKey,
    model: draft.model || aiCommit?.model,
  }
}
