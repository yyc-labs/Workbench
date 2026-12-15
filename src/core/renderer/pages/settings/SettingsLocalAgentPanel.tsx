import { Check, Download, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatLocalAgentCost, type LocalAgentPricingCurrency, listLocalAgentPricingCurrencies, localAgentCostCurrencySymbol, localAgentPricingCurrencyForLocale } from '../../../shared/localAgent/pricing'
import type { LocalAgentCompressionConfig, LocalAgentConfig, LocalAgentImportSource, LocalAgentModelConfig } from '../../../shared/localAgent/types'
import {
  MAX_LOCAL_AGENT_CONTEXT_WINDOW,
  MAX_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS,
  MAX_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE,
  MAX_LOCAL_AGENT_MAX_IMAGES_PER_RUN,
  MAX_LOCAL_AGENT_MAX_SUBAGENT_DEPTH,
  MAX_LOCAL_AGENT_SUBAGENT_MAX_STEPS,
  MAX_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS,
  MIN_LOCAL_AGENT_CONTEXT_WINDOW,
  MIN_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS,
  MIN_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE,
  MIN_LOCAL_AGENT_MAX_IMAGES_PER_RUN,
  MIN_LOCAL_AGENT_MAX_SUBAGENT_DEPTH,
  MIN_LOCAL_AGENT_SUBAGENT_MAX_STEPS,
  MIN_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS,
} from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ModalShell } from '../../components/ModalShell'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { Slider } from '../../components/ui/slider'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { AcpRuntimeConnectionsCard } from './AcpRuntimeConnectionsCard'
import { LocalAgentArchivedThreads } from './LocalAgentArchivedThreads'
import { LocalAgentBrowserSettings } from './LocalAgentBrowserSettings'
import { LocalAgentPricingFields } from './LocalAgentPricingFields'
import { LocalAgentSpendCard } from './LocalAgentSpendCard'
import { LocalAgentStorageSettings } from './LocalAgentStorageSettings'
import { createPricingDraft, type PricingDraft, pricingFromDraft } from './localAgentPricing'

type ModelDraft = {
  id: string
  name: string
  protocol: LocalAgentModelConfig['protocol']
  baseUrl: string
  apiKey: string
  apiKeyEnv: string
  model: string
  temperature: string
  maxTokens: string
  extendedThinking: boolean
  reasoningReplay: LocalAgentModelConfig['reasoningReplay']
  supportsVision: boolean
  upstreamTools: boolean
  contextWindow: string
  /** 计费单价 + 峰谷时段；忙时三档全空表示该模型不计费。 */
  pricing: PricingDraft
  enabled: boolean
  source: LocalAgentModelConfig['source']
  importedFrom?: string
}

function draftFromModel(model: LocalAgentModelConfig | null, currency: LocalAgentPricingCurrency): ModelDraft {
  return {
    id: model?.id ?? `local-${Date.now()}`,
    name: model?.name ?? '',
    protocol: model?.protocol ?? 'openai_chat',
    baseUrl: model?.baseUrl ?? '',
    apiKey: model?.apiKey ?? '',
    apiKeyEnv: model?.apiKeyEnv ?? '',
    model: model?.model ?? '',
    temperature: model?.temperature !== undefined ? String(model.temperature) : '',
    maxTokens: model?.maxTokens !== undefined ? String(model.maxTokens) : '',
    extendedThinking: model?.extendedThinking === 'enabled',
    reasoningReplay: model?.reasoningReplay,
    supportsVision: model?.supportsVision === true,
    upstreamTools: model?.upstreamTools === true,
    contextWindow: model?.contextWindow !== undefined ? String(model.contextWindow) : '',
    pricing: createPricingDraft(model?.pricing, currency),
    enabled: model?.enabled !== false,
    source: model?.source ?? 'manual',
    importedFrom: model?.importedFrom,
  }
}

const CONTEXT_WINDOW_PRESETS = [8_000, 16_000, 32_000, 64_000, 100_000, 128_000, 200_000, 256_000, 400_000, 512_000, 768_000, 1_000_000, 2_000_000, 4_000_000, 8_000_000, 10_000_000]
const CONTEXT_WINDOW_LABELED = new Set([200_000, 400_000, 1_000_000])

function formatContextWindowValue(value: number): string {
  if (value >= 1_000_000) {
    const m = value / 1_000_000
    return `${Number.isInteger(m) ? m : Math.round(m * 10) / 10}M`
  }
  return `${Math.round(value / 1_000)}K`
}

function contextWindowToIndex(value: number): number {
  let best = 0
  let bestDiff = Number.POSITIVE_INFINITY
  CONTEXT_WINDOW_PRESETS.forEach((preset, index) => {
    const diff = Math.abs(preset - value)
    if (diff < bestDiff) {
      bestDiff = diff
      best = index
    }
  })
  return best
}

export function SettingsLocalAgentPanel() {
  const { t, locale } = useI18n()
  // 界面显示币种跟随界面语言（中文=人民币，英文=美元）；编辑器默认先展示这套价。
  const displayCurrency = localAgentPricingCurrencyForLocale(locale)
  const config = useAppStore((s) => s.localAgentConfig)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const saveConfig = useAppStore((s) => s.saveLocalAgentConfig)
  const importModels = useAppStore((s) => s.importLocalAgentModels)
  const [editorOpen, setEditorOpen] = useState(false)
  const [draft, setDraft] = useState<ModelDraft>(() => draftFromModel(null, displayCurrency))
  const [deleteTarget, setDeleteTarget] = useState<LocalAgentModelConfig | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [compressionThreshold, setCompressionThreshold] = useState(String(config.compression.thresholdPercent))
  const [maxGlobal, setMaxGlobal] = useState(String(config.maxGlobalConcurrentRuns))
  const [maxSubagentDepth, setMaxSubagentDepth] = useState(String(config.maxSubagentDepth))
  const [subagentTimeoutMin, setSubagentTimeoutMin] = useState(String(Math.max(1, Math.round(config.subagentTimeoutMs / 60_000))))
  const [subagentMaxSteps, setSubagentMaxSteps] = useState(String(config.subagentMaxSteps))
  const [imageTokens, setImageTokens] = useState(String(config.imageTokenEstimate))
  const [maxImagesPerMessage, setMaxImagesPerMessage] = useState(String(config.maxImagesPerMessage))
  const [maxImagesPerRun, setMaxImagesPerRun] = useState(String(config.maxImagesPerRun))
  const [retryCount, setRetryCount] = useState(String(config.retry.maxRetries))
  const [retryIntervalSec, setRetryIntervalSec] = useState(String(Math.max(1, Math.round(config.retry.intervalMs / 1000))))
  const [trustDialogOpen, setTrustDialogOpen] = useState(false)
  const [trustIntent, setTrustIntent] = useState<'policy' | 'full'>('policy')
  const [allowText, setAllowText] = useState(config.commandAllowPatterns.join('\n'))
  const [denyText, setDenyText] = useState(config.commandDenyPatterns.join('\n'))
  const [importing, setImporting] = useState<LocalAgentImportSource | null>(null)

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  useEffect(() => {
    setCompressionThreshold(String(config.compression.thresholdPercent))
  }, [config.compression.thresholdPercent])

  useEffect(() => {
    setMaxGlobal(String(config.maxGlobalConcurrentRuns))
  }, [config.maxGlobalConcurrentRuns])

  useEffect(() => {
    setMaxSubagentDepth(String(config.maxSubagentDepth))
  }, [config.maxSubagentDepth])

  useEffect(() => {
    setSubagentTimeoutMin(String(Math.max(1, Math.round(config.subagentTimeoutMs / 60_000))))
  }, [config.subagentTimeoutMs])

  useEffect(() => {
    setSubagentMaxSteps(String(config.subagentMaxSteps))
  }, [config.subagentMaxSteps])

  useEffect(() => {
    setImageTokens(String(config.imageTokenEstimate))
  }, [config.imageTokenEstimate])

  useEffect(() => {
    setMaxImagesPerMessage(String(config.maxImagesPerMessage))
  }, [config.maxImagesPerMessage])

  useEffect(() => {
    setMaxImagesPerRun(String(config.maxImagesPerRun))
  }, [config.maxImagesPerRun])

  useEffect(() => {
    setRetryCount(String(config.retry.maxRetries))
  }, [config.retry.maxRetries])

  useEffect(() => {
    setRetryIntervalSec(String(Math.max(1, Math.round(config.retry.intervalMs / 1000))))
  }, [config.retry.intervalMs])

  useEffect(() => {
    setAllowText(config.commandAllowPatterns.join('\n'))
  }, [config.commandAllowPatterns])

  useEffect(() => {
    setDenyText(config.commandDenyPatterns.join('\n'))
  }, [config.commandDenyPatterns])

  const modelOptions = useMemo(() => config.models.map((model) => ({ value: model.id, label: model.name || model.model || model.id })), [config.models])

  const persist = useCallback(
    async (next: LocalAgentConfig) => {
      await saveConfig(next)
      toast.success(t('localAgent.settings.saved'))
    },
    [saveConfig, t],
  )

  const openNew = () => {
    setDraft(draftFromModel(null, displayCurrency))
    setEditorOpen(true)
  }

  const openEdit = (model: LocalAgentModelConfig) => {
    setDraft(draftFromModel(model, displayCurrency))
    setEditorOpen(true)
  }

  const handleSaveDraft = async () => {
    if (!draft.baseUrl.trim() || !draft.model.trim()) {
      toast.error(t('localAgent.settings.missingFields'))
      return
    }
    const temperature = Number(draft.temperature)
    const contextWindow = Number(draft.contextWindow)
    const maxTokens = Number(draft.maxTokens)
    const model: LocalAgentModelConfig = {
      id: draft.id,
      name: draft.name.trim() || draft.model.trim(),
      protocol: draft.protocol,
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey.trim() || undefined,
      apiKeyEnv: draft.apiKeyEnv.trim() || undefined,
      model: draft.model.trim(),
      temperature: Number.isFinite(temperature) && draft.temperature.trim() ? Math.min(2, Math.max(0, temperature)) : undefined,
      maxTokens: Number.isFinite(maxTokens) && draft.maxTokens.trim() ? Math.min(1_000_000, Math.max(1, Math.trunc(maxTokens))) : undefined,
      extendedThinking: draft.protocol === 'anthropic_messages' && draft.extendedThinking ? 'enabled' : undefined,
      reasoningReplay: draft.protocol === 'openai_chat' ? draft.reasoningReplay : undefined,
      supportsVision: draft.supportsVision,
      upstreamTools: (draft.protocol === 'anthropic_messages' || draft.protocol === 'openai_responses') && draft.upstreamTools ? true : undefined,
      contextWindow: draft.contextWindow.trim() && Number.isFinite(contextWindow) ? Math.min(MAX_LOCAL_AGENT_CONTEXT_WINDOW, Math.max(MIN_LOCAL_AGENT_CONTEXT_WINDOW, Math.trunc(contextWindow))) : undefined,
      pricing: pricingFromDraft(draft.pricing),
      enabled: draft.enabled,
      source: draft.source,
      importedFrom: draft.importedFrom,
    }
    const exists = config.models.some((item) => item.id === model.id)
    const models = exists ? config.models.map((item) => (item.id === model.id ? model : item)) : [...config.models, model]
    await persist({ ...config, models, activeModelId: config.activeModelId ?? model.id })
    setEditorOpen(false)
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    const models = config.models.filter((model) => model.id !== deleteTarget.id)
    await persist({ ...config, models, activeModelId: config.activeModelId === deleteTarget.id ? models[0]?.id : config.activeModelId })
    setDeleting(false)
    setDeleteTarget(null)
  }

  const handleSetActive = async (modelId: string) => {
    await persist({ ...config, activeModelId: modelId })
  }

  const handleToggleEnabled = async (model: LocalAgentModelConfig) => {
    const models = config.models.map((item) => (item.id === model.id ? { ...item, enabled: item.enabled === false } : item))
    await persist({ ...config, models })
  }

  const handleImport = async (source: LocalAgentImportSource) => {
    setImporting(source)
    try {
      const result = await importModels(source)
      const skipped = result.skipped.length > 0 ? ` · ${t('localAgent.settings.importSkipped', { count: String(result.skipped.length) })}` : ''
      toast.success(`${t('localAgent.settings.importResult', { count: String(result.imported.length) })}${skipped}`)
    } finally {
      setImporting(null)
    }
  }

  const persistCompression = async (patch: Partial<LocalAgentCompressionConfig>) => {
    await persist({ ...config, compression: { ...config.compression, ...patch } })
  }

  const commitCompressionThreshold = async () => {
    const value = Math.min(95, Math.max(50, Math.trunc(Number(compressionThreshold) || config.compression.thresholdPercent)))
    setCompressionThreshold(String(value))
    if (value !== config.compression.thresholdPercent) await persistCompression({ thresholdPercent: value })
  }

  const handleToggleAgentEnabled = async (enabled: boolean) => {
    if (enabled === config.enabled) return
    await persist({ ...config, enabled })
  }

  const handleCommandPolicy = async (policy: LocalAgentConfig['commandPolicy']) => {
    if (policy === config.commandPolicy) return
    // full 档最宽：命令与文件修改都免审批，单独用更强的说明确认。
    if (policy === 'full' && config.commandPolicy !== 'full') {
      setTrustIntent('full')
      setTrustDialogOpen(true)
      return
    }
    // auto 档会改变信任边界（只读命令免审批），先弹说明确认。
    if (policy === 'auto' && config.commandPolicy !== 'auto') {
      setTrustIntent('policy')
      setTrustDialogOpen(true)
      return
    }
    await persist({ ...config, commandPolicy: policy })
  }

  const confirmTrust = async () => {
    setTrustDialogOpen(false)
    await persist({ ...config, commandPolicy: trustIntent === 'full' ? 'full' : 'auto' })
  }

  const commitCommandRules = async () => {
    const allow = allowText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const deny = denyText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const next = { ...config, commandAllowPatterns: allow, commandDenyPatterns: deny }
    const changed = allow.join('\n') !== config.commandAllowPatterns.join('\n') || deny.join('\n') !== config.commandDenyPatterns.join('\n')
    if (changed) await persist(next)
  }

  const commitMaxGlobal = async () => {
    const value = Math.min(MAX_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS, Math.max(MIN_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS, Math.trunc(Number(maxGlobal) || config.maxGlobalConcurrentRuns)))
    setMaxGlobal(String(value))
    if (value !== config.maxGlobalConcurrentRuns) await persist({ ...config, maxGlobalConcurrentRuns: value })
  }

  const commitMaxSubagentDepth = async () => {
    const value = Math.min(MAX_LOCAL_AGENT_MAX_SUBAGENT_DEPTH, Math.max(MIN_LOCAL_AGENT_MAX_SUBAGENT_DEPTH, Math.trunc(Number(maxSubagentDepth) || config.maxSubagentDepth)))
    setMaxSubagentDepth(String(value))
    if (value !== config.maxSubagentDepth) await persist({ ...config, maxSubagentDepth: value })
  }

  /** 界面按分钟编辑，落盘统一用毫秒；秒级下限同样按分钟取整后再夹回合法区间。 */
  const commitSubagentTimeout = async () => {
    const minutes = Math.trunc(Number(subagentTimeoutMin) || Math.round(config.subagentTimeoutMs / 60_000))
    const ms = Math.min(MAX_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS, Math.max(MIN_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS, minutes * 60_000))
    setSubagentTimeoutMin(String(Math.max(1, Math.round(ms / 60_000))))
    if (ms !== config.subagentTimeoutMs) await persist({ ...config, subagentTimeoutMs: ms })
  }

  /** 0 = 不做轮次限制（子 Agent 仍受无进展护栏与墙钟预算约束）；清空输入不当作 0，而是回填当前值。 */
  const commitSubagentMaxSteps = async () => {
    const parsed = Number(subagentMaxSteps)
    const next = subagentMaxSteps.trim() !== '' && Number.isFinite(parsed) ? Math.trunc(parsed) : config.subagentMaxSteps
    const value = Math.min(MAX_LOCAL_AGENT_SUBAGENT_MAX_STEPS, Math.max(MIN_LOCAL_AGENT_SUBAGENT_MAX_STEPS, next))
    setSubagentMaxSteps(String(value))
    if (value !== config.subagentMaxSteps) await persist({ ...config, subagentMaxSteps: value })
  }

  const commitImageTokens = async () => {
    const value = Math.min(8_000, Math.max(100, Math.trunc(Number(imageTokens) || config.imageTokenEstimate)))
    setImageTokens(String(value))
    if (value !== config.imageTokenEstimate) await persist({ ...config, imageTokenEstimate: value })
  }

  const commitMaxImagesPerMessage = async () => {
    const value = Math.min(MAX_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE, Math.max(MIN_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE, Math.trunc(Number(maxImagesPerMessage) || config.maxImagesPerMessage)))
    setMaxImagesPerMessage(String(value))
    if (value !== config.maxImagesPerMessage) await persist({ ...config, maxImagesPerMessage: value })
  }

  const commitMaxImagesPerRun = async () => {
    // 0 = 不限张数：不能用 `Number(x) || fallback`，否则 0 会被当成空值。
    const parsed = Number(maxImagesPerRun)
    const next = maxImagesPerRun.trim() !== '' && Number.isFinite(parsed) ? Math.trunc(parsed) : config.maxImagesPerRun
    const value = Math.min(MAX_LOCAL_AGENT_MAX_IMAGES_PER_RUN, Math.max(MIN_LOCAL_AGENT_MAX_IMAGES_PER_RUN, next))
    setMaxImagesPerRun(String(value))
    if (value !== config.maxImagesPerRun) await persist({ ...config, maxImagesPerRun: value })
  }

  const persistRetry = async (patch: Partial<LocalAgentConfig['retry']>) => {
    await persist({ ...config, retry: { ...config.retry, ...patch } })
  }

  const commitRetryCount = async () => {
    const value = Math.min(10, Math.max(0, Math.trunc(Number(retryCount) || 0)))
    setRetryCount(String(value))
    if (value !== config.retry.maxRetries) await persistRetry({ maxRetries: value })
  }

  const commitRetryInterval = async () => {
    const seconds = Math.min(30, Math.max(1, Math.trunc(Number(retryIntervalSec) || 3)))
    setRetryIntervalSec(String(seconds))
    if (seconds * 1000 !== config.retry.intervalMs) await persistRetry({ intervalMs: seconds * 1000 })
  }

  const visionModels = config.models.filter((model) => model.supportsVision === true)
  const textModels = config.models.filter((model) => model.supportsVision !== true)

  const renderModelCard = (model: LocalAgentModelConfig) => {
    const active = config.activeModelId === model.id
    const enabled = model.enabled !== false
    // 卡片上只展示一套价：界面语言对应的那套；这套没填就退回另一套，不至于什么都不显示。
    const badgeCurrency = model.pricing && !model.pricing.rates[displayCurrency] ? (listLocalAgentPricingCurrencies(model.pricing)[0] ?? displayCurrency) : displayCurrency
    const badge = { currency: badgeCurrency, tier: model.pricing?.rates[badgeCurrency] }
    return (
      <div key={model.id} className={`flex flex-wrap items-center gap-3 rounded-[18px] border px-4 py-3 ${active ? 'border-[color:var(--color-primary)]/30 bg-[color:var(--color-card)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-card)]/50'}`}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-[color:var(--color-foreground)]">{model.name || model.model || model.id}</span>
            <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{model.protocol}</span>
            {model.source && model.source !== 'manual' ? <span className="rounded-full bg-[color:var(--color-primary)]/10 px-1.5 py-0.5 text-[10px] text-[color:var(--color-primary)]">{model.source === 'import-gateway' ? 'gateway' : 'ai-commit'}</span> : null}
            {badge.tier ? (
              <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">
                {t('localAgent.settings.priceBadge', {
                  peak: `${localAgentCostCurrencySymbol(badge.currency)}${String(badge.tier.peak.input)}`,
                  offPeak: badge.tier.offPeak ? formatLocalAgentCost(badge.tier.offPeak.input, badge.currency) : t('localAgent.settings.priceBadgeFlat'),
                })}
              </span>
            ) : null}
            {active ? <span className="rounded-full bg-[color:var(--color-success)]/15 px-1.5 py-0.5 text-[10px] text-[color:var(--color-success)]">{t('localAgent.settings.active')}</span> : null}
            {!enabled ? <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.disabled')}</span> : null}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-[color:var(--color-muted-foreground)]">
            {model.baseUrl} · {model.model || '—'}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="inline-flex h-7 items-center rounded-full px-2 text-[11px] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={() => {
              if (!active) void handleSetActive(model.id)
            }}
            disabled={active}
          >
            <Check className="mr-1 h-3 w-3" />
            {t('localAgent.settings.setActive')}
          </button>
          <button type="button" className="inline-flex h-7 items-center rounded-full px-2 text-[11px] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={() => void handleToggleEnabled(model)}>
            {enabled ? t('localAgent.settings.disabled') : t('localAgent.settings.enabled')}
          </button>
          <button
            type="button"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={() => openEdit(model)}
            title={t('localAgent.settings.editModel')}
            aria-label={t('localAgent.settings.editModel')}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-destructive)]/10 hover:text-[color:var(--color-destructive)]"
            onClick={() => setDeleteTarget(model)}
            title={t('localAgent.settings.delete')}
            aria-label={t('localAgent.settings.delete')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      <div>
        <p className="section-label mb-3">{t('localAgent.settings.kicker')}</p>
        <h2 className="text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">{t('localAgent.settings.title')}</h2>
        <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.description')}</p>
      </div>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.enabledTitle')}</h3>
            <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.enabledNote')}</p>
          </div>
          <div className="quiet-control inline-flex shrink-0 items-center gap-1 rounded-full p-1">
            <button type="button" className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.enabled ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`} onClick={() => void handleToggleAgentEnabled(true)}>
              {t('localAgent.settings.enabledOn')}
            </button>
            <button type="button" className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${!config.enabled ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`} onClick={() => void handleToggleAgentEnabled(false)}>
              {t('localAgent.settings.enabledOff')}
            </button>
          </div>
        </div>
        {!config.enabled ? <p className="mt-3 text-[10px] leading-5 text-[color:var(--color-warning)]">{t('localAgent.settings.enabledOffHint')}</p> : null}
      </section>

      <AcpRuntimeConnectionsCard />

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.modelsTitle')}</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[color:var(--color-foreground)]" onClick={openNew}>
              <Plus className="h-3.5 w-3.5" />
              {t('localAgent.settings.addModel')}
            </button>
            <button
              type="button"
              className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[color:var(--color-foreground)] disabled:opacity-50"
              onClick={() => {
                void handleImport('gateway')
              }}
              disabled={importing !== null}
              title={t('localAgent.settings.importGateway')}
            >
              <Download className="h-3.5 w-3.5" />
              {t('localAgent.settings.importGateway')}
            </button>
            <button
              type="button"
              className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[color:var(--color-foreground)] disabled:opacity-50"
              onClick={() => {
                void handleImport('ai-commit')
              }}
              disabled={importing !== null}
              title={t('localAgent.settings.importAiCommit')}
            >
              <Download className="h-3.5 w-3.5" />
              {t('localAgent.settings.importAiCommit')}
            </button>
          </div>
        </div>

        {config.models.length === 0 ? (
          <p className="mt-3 rounded-[16px] border border-dashed border-[color:var(--color-border)] px-4 py-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.modelsEmpty')}</p>
        ) : (
          <>
            <p className="mt-3 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.modelsCacheHint')}</p>
            {[
              { key: 'vision', label: t('localAgent.settings.modelsGroupVision'), models: visionModels },
              { key: 'text', label: t('localAgent.settings.modelsGroupText'), models: textModels },
            ]
              .filter((group) => group.models.length > 0)
              .map((group) => (
                <div key={group.key} className="mt-4">
                  <div className="flex items-baseline justify-between gap-2 px-1">
                    <span className="text-[11px] font-semibold text-[color:var(--color-muted-foreground)]">{group.label}</span>
                    <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{group.models.length}</span>
                  </div>
                  <div className="mt-2 space-y-2">{group.models.map(renderModelCard)}</div>
                </div>
              ))}
          </>
        )}
        {modelOptions.length === 0 ? <p className="mt-2 text-[11px] text-[color:var(--color-warning)]">{t('localAgent.settings.noModelsHint')}</p> : null}
        {modelOptions.length > 1 ? (
          <div className="mt-4">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.fallbackModel')}</span>
            <Select
              ariaLabel={t('localAgent.settings.fallbackModel')}
              value={config.fallbackModelId ?? ''}
              options={[{ value: '', label: t('localAgent.settings.fallbackModelNone') }, ...modelOptions.filter((option) => option.value !== config.activeModelId)]}
              onChange={(value) => void persist({ ...config, fallbackModelId: value || undefined })}
              textSize="xs"
              triggerClassName="h-8 w-full text-[11px]"
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.fallbackModelHint')}</span>
          </div>
        ) : null}
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.writeSafetyTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.writeSafetyNote')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.commandPolicy')}</span>
            <div className="quiet-control inline-flex items-center gap-1 rounded-full p-1">
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.commandPolicy === 'auto' ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
                onClick={() => void handleCommandPolicy('auto')}
              >
                {t('localAgent.settings.commandPolicyAuto')}
              </button>
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.commandPolicy === 'ask' ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
                onClick={() => void handleCommandPolicy('ask')}
              >
                {t('localAgent.settings.commandPolicyAsk')}
              </button>
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.commandPolicy === 'full' ? 'bg-[color:var(--color-destructive)]/12 text-[color:var(--color-destructive)] shadow-sm' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-destructive)]'}`}
                onClick={() => void handleCommandPolicy('full')}
              >
                {t('localAgent.settings.commandPolicyFull')}
              </button>
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.commandPolicy === 'disabled' ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
                onClick={() => void handleCommandPolicy('disabled')}
              >
                {t('localAgent.settings.commandPolicyDisabled')}
              </button>
            </div>
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.commandPolicyHint')}</span>
          </div>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.maxGlobalRuns')}</span>
            <Input
              type="number"
              min={MIN_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS}
              max={MAX_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS}
              value={maxGlobal}
              onChange={(event) => setMaxGlobal(event.target.value)}
              onBlur={() => {
                void commitMaxGlobal()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitMaxGlobal()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.maxGlobalRunsHint')}</span>
          </div>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.allowPatterns')}</span>
            <textarea
              className="w-full min-h-[84px] resize-y rounded-[12px] border bg-[color:var(--color-card)]/60 px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
              style={{ borderColor: 'var(--color-border)' }}
              value={allowText}
              placeholder={t('localAgent.settings.allowPatternsPlaceholder')}
              onChange={(event) => setAllowText(event.target.value)}
              onBlur={() => {
                void commitCommandRules()
              }}
            />
          </div>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.denyPatterns')}</span>
            <textarea
              className="w-full min-h-[84px] resize-y rounded-[12px] border bg-[color:var(--color-card)]/60 px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
              style={{ borderColor: 'var(--color-border)' }}
              value={denyText}
              placeholder={t('localAgent.settings.denyPatternsPlaceholder')}
              onChange={(event) => setDenyText(event.target.value)}
              onBlur={() => {
                void commitCommandRules()
              }}
            />
          </div>
        </div>
        <span className="mt-2 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.commandRulesHint')}</span>
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.retryTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.retryNote')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.retryCount')}</span>
            <Input
              type="number"
              min={0}
              max={10}
              value={retryCount}
              onChange={(event) => setRetryCount(event.target.value)}
              onBlur={() => {
                void commitRetryCount()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitRetryCount()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.retryCountHint')}</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.retryInterval')}</span>
            <Input
              type="number"
              min={1}
              max={30}
              value={retryIntervalSec}
              onChange={(event) => setRetryIntervalSec(event.target.value)}
              onBlur={() => {
                void commitRetryInterval()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitRetryInterval()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.retryIntervalHint')}</span>
          </label>
        </div>
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.subagentTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.subagentNote')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.maxSubagentDepth')}</span>
            <Input
              type="number"
              min={MIN_LOCAL_AGENT_MAX_SUBAGENT_DEPTH}
              max={MAX_LOCAL_AGENT_MAX_SUBAGENT_DEPTH}
              value={maxSubagentDepth}
              onChange={(event) => setMaxSubagentDepth(event.target.value)}
              onBlur={() => {
                void commitMaxSubagentDepth()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitMaxSubagentDepth()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.maxSubagentDepthHint')}</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.subagentTimeout')}</span>
            <Input
              type="number"
              min={Math.max(1, Math.round(MIN_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS / 60_000))}
              max={Math.round(MAX_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS / 60_000)}
              value={subagentTimeoutMin}
              onChange={(event) => setSubagentTimeoutMin(event.target.value)}
              onBlur={() => {
                void commitSubagentTimeout()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitSubagentTimeout()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.subagentTimeoutHint')}</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.subagentMaxSteps')}</span>
            <Input
              type="number"
              min={MIN_LOCAL_AGENT_SUBAGENT_MAX_STEPS}
              max={MAX_LOCAL_AGENT_SUBAGENT_MAX_STEPS}
              value={subagentMaxSteps}
              onChange={(event) => setSubagentMaxSteps(event.target.value)}
              onBlur={() => {
                void commitSubagentMaxSteps()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitSubagentMaxSteps()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.subagentMaxStepsHint')}</span>
          </label>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.subagentModel')}</span>
            <Select
              ariaLabel={t('localAgent.settings.subagentModel')}
              value={config.subagentModelId ?? ''}
              options={[{ value: '', label: t('localAgent.settings.subagentModelFollow') }, ...modelOptions]}
              onChange={(value) => void persist({ ...config, subagentModelId: value || undefined })}
              textSize="xs"
              triggerClassName="h-8 w-full text-[11px]"
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.subagentModelHint')}</span>
          </div>
        </div>
        <p className="mt-3 text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.subagentFreezeHint')}</p>
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.runTaskToolsTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.runTaskToolsNote')}</p>
        <div className="mt-4 quiet-control inline-flex items-center gap-1 rounded-full p-1">
          {(['merged', 'split'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.runTaskTools === mode ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
              onClick={() => {
                if (mode !== config.runTaskTools) void persist({ ...config, runTaskTools: mode })
              }}
            >
              {t(mode === 'merged' ? 'localAgent.settings.runTaskToolsMerged' : 'localAgent.settings.runTaskToolsSplit')}
            </button>
          ))}
        </div>
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.sendWhileRunningTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.sendWhileRunningNote')}</p>
        <div className="mt-4 quiet-control inline-flex items-center gap-1 rounded-full p-1">
          {(['queue', 'interject'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.sendWhileRunning === mode ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
              onClick={() => {
                if (mode !== config.sendWhileRunning) void persist({ ...config, sendWhileRunning: mode })
              }}
            >
              {t(mode === 'queue' ? 'localAgent.settings.sendWhileRunningQueue' : 'localAgent.settings.sendWhileRunningInterject')}
            </button>
          ))}
        </div>
        <span className="mt-2 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t(config.sendWhileRunning === 'queue' ? 'localAgent.settings.sendWhileRunningQueueHint' : 'localAgent.settings.sendWhileRunningInterjectHint')}</span>
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.imagesTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.imagesNote')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.maxImagesPerMessage')}</span>
            <Input
              type="number"
              min={MIN_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE}
              max={MAX_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE}
              value={maxImagesPerMessage}
              onChange={(event) => setMaxImagesPerMessage(event.target.value)}
              onBlur={() => {
                void commitMaxImagesPerMessage()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitMaxImagesPerMessage()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.maxImagesPerMessageHint')}</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.maxImagesPerRun')}</span>
            <Input
              type="number"
              min={MIN_LOCAL_AGENT_MAX_IMAGES_PER_RUN}
              max={MAX_LOCAL_AGENT_MAX_IMAGES_PER_RUN}
              value={maxImagesPerRun}
              onChange={(event) => setMaxImagesPerRun(event.target.value)}
              onBlur={() => {
                void commitMaxImagesPerRun()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitMaxImagesPerRun()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.maxImagesPerRunHint')}</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.imageTokenEstimate')}</span>
            <Input
              type="number"
              min={100}
              max={8000}
              value={imageTokens}
              onChange={(event) => setImageTokens(event.target.value)}
              onBlur={() => {
                void commitImageTokens()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitImageTokens()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.imageTokenEstimateHint')}</span>
          </label>
        </div>
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.compressionTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.compressionNote')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.compressionThreshold')}</span>
            <Input
              type="number"
              min={50}
              max={95}
              value={compressionThreshold}
              onChange={(event) => setCompressionThreshold(event.target.value)}
              onBlur={() => {
                void commitCompressionThreshold()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitCompressionThreshold()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.compressionThresholdHint')}</span>
          </label>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.compressionAuto')}</span>
            <div className="quiet-control inline-flex items-center gap-1 rounded-full p-1">
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.compression.enabled ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
                onClick={() => void persistCompression({ enabled: true })}
              >
                {t('localAgent.settings.compressionOn')}
              </button>
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${!config.compression.enabled ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
                onClick={() => void persistCompression({ enabled: false })}
              >
                {t('localAgent.settings.compressionOff')}
              </button>
            </div>
          </div>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.compressionModel')}</span>
            <Select
              ariaLabel={t('localAgent.settings.compressionModel')}
              value={config.compression.modelId ?? ''}
              options={[{ value: '', label: t('localAgent.settings.compressionModelDefault') }, ...modelOptions]}
              onChange={(value) => void persistCompression({ modelId: value || undefined })}
              textSize="xs"
              triggerClassName="h-8 w-full text-[11px]"
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.compressionModelHint')}</span>
          </div>
        </div>
      </section>

      <LocalAgentBrowserSettings config={config} onPersist={persist} />

      <LocalAgentSpendCard />

      <LocalAgentArchivedThreads />

      <LocalAgentStorageSettings config={config} onPersist={persist} />

      <ModalShell open={editorOpen} onClose={() => setEditorOpen(false)} widthClassName="max-w-[820px]" ariaLabel={t('localAgent.settings.editModel')}>
        <div className="max-h-[min(80vh,760px)] overflow-y-auto px-5 py-5">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.settings.editModel')}</h2>
          <div className="mt-4 grid gap-5 md:grid-cols-2 md:items-start">
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.name')}</span>
                <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder={t('localAgent.settings.namePlaceholder')} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.baseUrl')}</span>
                <Input value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} placeholder="https://api.deepseek.com" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.modelName')}</span>
                <Input value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} placeholder="deepseek-chat" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.apiKey')}</span>
                <Input type="password" value={draft.apiKey} onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} placeholder="sk-..." />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.apiKeyEnv')}</span>
                <Input value={draft.apiKeyEnv} onChange={(event) => setDraft({ ...draft, apiKeyEnv: event.target.value })} placeholder="DEEPSEEK_API_KEY" />
                <span className="mt-1 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.apiKeyEnvHint')}</span>
              </label>
            </div>
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.temperature')}</span>
                <Input type="number" min={0} max={2} step={0.1} value={draft.temperature} onChange={(event) => setDraft({ ...draft, temperature: event.target.value })} placeholder={t('localAgent.settings.temperaturePlaceholder')} />
              </label>
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.contextWindow')}</span>
                  <span className="text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{formatContextWindowValue(Math.trunc(Number(draft.contextWindow) || 200_000))}</span>
                </div>
                <div className="mt-2">
                  <Slider
                    aria-label={t('localAgent.settings.contextWindow')}
                    value={contextWindowToIndex(Math.trunc(Number(draft.contextWindow) || 200_000))}
                    min={0}
                    max={CONTEXT_WINDOW_PRESETS.length - 1}
                    step={1}
                    onValueChange={(index) => setDraft({ ...draft, contextWindow: String(CONTEXT_WINDOW_PRESETS[index]) })}
                  />
                </div>
                {/* 刻度按百分比定位，并按滑杆拇指半径内缩，保证与拇指中心对齐。 */}
                <div className="relative mt-1 h-6 px-[7px]">
                  {CONTEXT_WINDOW_PRESETS.map((preset, index) => (
                    <span key={preset} className="absolute flex -translate-x-1/2 flex-col items-center gap-1" style={{ left: `${(index / (CONTEXT_WINDOW_PRESETS.length - 1)) * 100}%` }}>
                      <span className={`w-px ${CONTEXT_WINDOW_LABELED.has(preset) ? 'h-2 bg-[color:var(--color-muted-foreground)]/60' : 'h-1 bg-[color:var(--color-border)]'}`} />
                      {CONTEXT_WINDOW_LABELED.has(preset) ? <span className="whitespace-nowrap text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{formatContextWindowValue(preset)}</span> : null}
                    </span>
                  ))}
                </div>
                <span className="block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.contextWindowHint')}</span>
              </div>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.protocol')}</span>
                <Select
                  ariaLabel={t('localAgent.settings.protocol')}
                  value={draft.protocol}
                  options={[
                    { value: 'openai_chat', label: 'openai_chat' },
                    { value: 'openai_responses', label: 'openai_responses' },
                    { value: 'anthropic_messages', label: 'anthropic_messages' },
                  ]}
                  onChange={(value) => setDraft({ ...draft, protocol: value === 'anthropic_messages' || value === 'openai_responses' ? value : 'openai_chat' })}
                />
                <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.protocolHint')}</span>
              </label>
              {/* anthropic 走 thinking blocks 原样回传，不受这里影响；只有 openai_chat 需要选。 */}
              {draft.protocol === 'openai_chat' ? (
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.reasoningReplay')}</span>
                  <Select
                    ariaLabel={t('localAgent.settings.reasoningReplay')}
                    value={draft.reasoningReplay ?? 'field'}
                    options={[
                      { value: 'field', label: t('localAgent.settings.reasoningReplayField') },
                      { value: 'merge', label: t('localAgent.settings.reasoningReplayMerge') },
                      { value: 'auto', label: t('localAgent.settings.reasoningReplayAuto') },
                      { value: 'drop', label: t('localAgent.settings.reasoningReplayDrop') },
                    ]}
                    onChange={(value) => setDraft({ ...draft, reasoningReplay: value === 'merge' || value === 'auto' || value === 'drop' ? value : 'field' })}
                  />
                  <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.reasoningReplayHint')}</span>
                </label>
              ) : null}
              {draft.protocol !== 'openai_chat' ? (
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.maxTokens')}</span>
                  <Input type="number" min={1} max={1_000_000} step={1} value={draft.maxTokens} onChange={(event) => setDraft({ ...draft, maxTokens: event.target.value })} placeholder="8192" />
                  <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.maxTokensHint')}</span>
                </label>
              ) : null}
              {draft.protocol === 'anthropic_messages' ? (
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[color:var(--color-foreground)]">
                  <Checkbox className="h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={draft.extendedThinking} onChange={() => setDraft({ ...draft, extendedThinking: !draft.extendedThinking })} />
                  {t('localAgent.settings.extendedThinking')}
                  <span className="text-[10px] font-normal text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.extendedThinkingHint')}</span>
                </label>
              ) : null}
              {draft.protocol === 'anthropic_messages' || draft.protocol === 'openai_responses' ? (
                <label className="inline-flex items-start gap-2 text-xs font-medium text-[color:var(--color-foreground)]">
                  <Checkbox className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={draft.upstreamTools} onChange={() => setDraft({ ...draft, upstreamTools: !draft.upstreamTools })} />
                  {t('localAgent.settings.upstreamTools')}
                  <span className="text-[10px] font-normal leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.upstreamToolsHint')}</span>
                </label>
              ) : null}
              <label className="inline-flex items-start gap-2 text-xs font-medium text-[color:var(--color-foreground)]">
                <Checkbox className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={draft.supportsVision} onChange={() => setDraft({ ...draft, supportsVision: !draft.supportsVision })} />
                {t('localAgent.settings.supportsVision')}
                <span className="text-[10px] font-normal leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.supportsVisionHint')}</span>
              </label>
            </div>
          </div>
          <div className="mt-5">
            <LocalAgentPricingFields draft={draft.pricing} onChange={(pricing) => setDraft({ ...draft, pricing })} />
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className="quiet-control inline-flex h-9 items-center rounded-full px-4 text-sm font-medium" onClick={() => setEditorOpen(false)}>
              {t('localAgent.settings.cancel')}
            </button>
            <button type="button" className="inline-flex h-9 items-center rounded-full bg-[color:var(--color-primary)] px-4 text-sm font-medium text-[color:var(--color-primary-foreground)] hover:bg-[color:var(--color-primary-hover)]" onClick={() => void handleSaveDraft()}>
              {t('localAgent.settings.save')}
            </button>
          </div>
        </div>
      </ModalShell>

      <ConfirmDialog
        open={trustDialogOpen}
        onClose={() => setTrustDialogOpen(false)}
        onConfirm={() => {
          void confirmTrust()
        }}
        ariaLabel={t('localAgent.settings.trustTitle')}
        title={t('localAgent.settings.trustTitle')}
        description={trustIntent === 'full' ? t('localAgent.settings.trustFullDescription') : t('localAgent.settings.trustPolicyDescription')}
        confirmLabel={t('localAgent.settings.trustConfirm')}
        riskText={t('localAgent.settings.trustRisk')}
        ackLabel={trustIntent === 'full' ? t('localAgent.settings.trustAckFull') : t('localAgent.settings.trustAckPolicy')}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          void handleDelete()
        }}
        ariaLabel={t('localAgent.settings.delete')}
        title={t('localAgent.settings.deleteConfirmTitle')}
        description={t('localAgent.settings.deleteConfirmDescription')}
        confirmLabel={t('localAgent.settings.delete')}
        confirmVariant="destructive"
        busy={deleting}
      />
    </div>
  )
}
