import type { AiGatewayUpstreamProtocol } from './types/gateway'

/**
 * 供应商预设：只保存「怎么连」（协议 / Base URL / 模型名），不保存密钥。
 * 密钥仍写在各目标（网关、Claude 配置档、Codex、本地 Agent、AI 提交）的原有字段里，
 * 因此换目标、换环境都不必重复输入协议和地址。
 */
export interface AiProviderPreset {
  /** 内置预设为 `builtin:` 前缀，用户自建为 `preset-` 前缀。 */
  id: string
  name: string
  protocol: AiGatewayUpstreamProtocol
  baseUrl: string
  /** 该供应商常用模型名；第一个作为应用时的默认模型。 */
  models: string[]
  /** 常用环境变量名提示，仅用于界面说明，不参与执行。 */
  apiKeyEnv?: string
  docsUrl?: string
  /** 内置预设来自代码目录，不可删除，也不允许同名自建项覆盖。 */
  builtin?: boolean
}

const BUILTIN_PRESET_ID_PREFIX = 'builtin:'
const CUSTOM_PRESET_ID_PREFIX = 'preset-'
const MAX_PRESET_MODELS = 24

/** 内置常见供应商：应用后只剩密钥要填。 */
export const BUILTIN_AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'builtin:anthropic',
    name: 'Anthropic',
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
    apiKeyEnv: 'ANTHROPIC_AUTH_TOKEN',
    docsUrl: 'https://docs.anthropic.com',
    builtin: true,
  },
  {
    id: 'builtin:openai',
    name: 'OpenAI',
    protocol: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-5.2', 'gpt-5.1-mini', 'gpt-4o-mini'],
    apiKeyEnv: 'OPENAI_API_KEY',
    docsUrl: 'https://platform.openai.com/docs',
    builtin: true,
  },
  {
    id: 'builtin:deepseek',
    name: 'DeepSeek',
    protocol: 'openai_chat',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    docsUrl: 'https://api-docs.deepseek.com',
    builtin: true,
  },
  {
    id: 'builtin:zhipu',
    name: '智谱 GLM',
    protocol: 'openai_chat',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4.6', 'glm-4.5-air', 'glm-4-flash'],
    apiKeyEnv: 'ZHIPU_API_KEY',
    docsUrl: 'https://open.bigmodel.cn/dev/api',
    builtin: true,
  },
  {
    id: 'builtin:moonshot',
    name: 'Kimi (Moonshot)',
    protocol: 'openai_chat',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2-turbo-preview', 'moonshot-v1-128k', 'moonshot-v1-32k'],
    apiKeyEnv: 'MOONSHOT_API_KEY',
    docsUrl: 'https://platform.moonshot.cn/docs',
    builtin: true,
  },
  {
    id: 'builtin:dashscope',
    name: '通义千问 (DashScope)',
    protocol: 'openai_chat',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen3-max', 'qwen-plus', 'qwen-turbo'],
    apiKeyEnv: 'DASHSCOPE_API_KEY',
    docsUrl: 'https://help.aliyun.com/zh/model-studio',
    builtin: true,
  },
  {
    id: 'builtin:openrouter',
    name: 'OpenRouter',
    protocol: 'openai_chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['anthropic/claude-sonnet-4.5', 'openai/gpt-5.2', 'deepseek/deepseek-chat'],
    apiKeyEnv: 'OPENROUTER_API_KEY',
    docsUrl: 'https://openrouter.ai/docs',
    builtin: true,
  },
  {
    id: 'builtin:siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai_chat',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-235B-A22B'],
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    docsUrl: 'https://docs.siliconflow.cn',
    builtin: true,
  },
  {
    id: 'builtin:ark',
    name: '火山方舟 Ark',
    protocol: 'openai_chat',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: ['doubao-seed-1-6', 'deepseek-v3-1'],
    apiKeyEnv: 'ARK_API_KEY',
    docsUrl: 'https://www.volcengine.com/docs/82379',
    builtin: true,
  },
  {
    id: 'builtin:groq',
    name: 'Groq',
    protocol: 'openai_chat',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'gpt-oss-120b'],
    apiKeyEnv: 'GROQ_API_KEY',
    docsUrl: 'https://console.groq.com/docs',
    builtin: true,
  },
]

const AI_PROVIDER_PRESET_PROTOCOLS: readonly AiGatewayUpstreamProtocol[] = ['openai_chat', 'openai_responses', 'anthropic_messages']

function isAiProviderPresetProtocol(value: unknown): value is AiGatewayUpstreamProtocol {
  return typeof value === 'string' && (AI_PROVIDER_PRESET_PROTOCOLS as readonly string[]).includes(value)
}

function slugPresetId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
}

export function isBuiltinAiProviderPresetId(id: string | undefined): boolean {
  return Boolean(id && id.startsWith(BUILTIN_PRESET_ID_PREFIX))
}

/** 新建自建供应商预设时的稳定 id。 */
export function createAiProviderPresetId(seed: string, now: number = Date.now()): string {
  const slug = slugPresetId(seed)
  const suffix = `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`
  return `${CUSTOM_PRESET_ID_PREFIX}${slug ? `${slug}-` : ''}${suffix}`
}

export function normalizeAiProviderPresetModels(value: unknown): string[] {
  const rawItems = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\r\n,，]/) : []
  const models: string[] = []
  for (const item of rawItems) {
    if (typeof item !== 'string') continue
    const model = item.trim()
    if (!model || models.includes(model)) continue
    models.push(model)
    if (models.length >= MAX_PRESET_MODELS) break
  }
  return models
}

/** 归一化用户自建的供应商预设；内置项永远来自代码目录，不落盘也不允许被覆盖。 */
export function normalizeAiProviderPresets(value: unknown): AiProviderPreset[] {
  if (!Array.isArray(value)) return []
  const usedIds = new Set<string>()
  const presets: AiProviderPreset[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Partial<AiProviderPreset>
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name) continue
    const slug = slugPresetId(name)
    const explicitId = typeof raw.id === 'string' ? raw.id.trim() : ''
    const id = explicitId || `${CUSTOM_PRESET_ID_PREFIX}${slug || 'provider'}`
    if (usedIds.has(id) || isBuiltinAiProviderPresetId(id)) continue
    usedIds.add(id)
    const apiKeyEnv = typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : ''
    const docsUrl = typeof raw.docsUrl === 'string' ? raw.docsUrl.trim() : ''
    presets.push({
      id,
      name,
      protocol: isAiProviderPresetProtocol(raw.protocol) ? raw.protocol : 'openai_chat',
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '',
      models: normalizeAiProviderPresetModels(raw.models),
      apiKeyEnv: apiKeyEnv || undefined,
      docsUrl: docsUrl || undefined,
      builtin: false,
    })
  }
  return presets
}

/** 供应商库展示顺序：自己存的排在内置前面，常用的不必翻。 */
export function listAiProviderPresets(customPresets?: readonly AiProviderPreset[] | null): AiProviderPreset[] {
  const custom = normalizeAiProviderPresets(customPresets ?? [])
  return [...custom, ...BUILTIN_AI_PROVIDER_PRESETS.map((preset) => ({ ...preset, models: [...preset.models] }))]
}

export function findAiProviderPreset(presets: readonly AiProviderPreset[] | undefined, presetId: string | undefined): AiProviderPreset | undefined {
  const normalizedId = presetId?.trim()
  if (!normalizedId) return undefined
  return presets?.find((preset) => preset.id === normalizedId)
}

/** 按 id 覆盖写回，未命中则追加：用于「存为供应商」。 */
export function mergeAiProviderPreset(presets: readonly AiProviderPreset[] | undefined, preset: AiProviderPreset): AiProviderPreset[] {
  const current = normalizeAiProviderPresets(presets ?? [])
  if (isBuiltinAiProviderPresetId(preset.id)) return current
  const exists = current.some((item) => item.id === preset.id)
  return exists ? current.map((item) => (item.id === preset.id ? { ...preset, builtin: false } : item)) : [...current, { ...preset, builtin: false }]
}

export function removeAiProviderPreset(presets: readonly AiProviderPreset[] | undefined, presetId: string): AiProviderPreset[] {
  return normalizeAiProviderPresets(presets ?? []).filter((preset) => preset.id !== presetId)
}

/** 应用预设时的默认模型：第一个模型；没有模型时留空由用户填写。 */
export function getAiProviderPresetDefaultModel(preset: AiProviderPreset | undefined): string {
  return preset?.models[0] ?? ''
}
