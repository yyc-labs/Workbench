import { BookmarkPlus, Boxes, Bot, Check, CheckCircle2, ChevronDown, CircleAlert, KeyRound, LoaderCircle, Pencil, Play, Plus, Router, Sparkles, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { findAiProviderPreset, listAiProviderPresets, mergeAiProviderPreset, normalizeAiProviderPresets, removeAiProviderPreset, type AiProviderPreset } from '../../../shared/aiProviderPresets'
import type { AiConnectionTestProtocol, AiConnectionTestResult, CodexSettingsSnapshot } from '../../../shared/types'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ModalShell } from '../../components/ModalShell'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Select, type SelectOption } from '../../components/ui/select'
import { AiProviderPresetLibrary } from './modelHub/AiProviderPresetLibrary'
import {
  HUB_TARGETS,
  applyAiProviderPresetToDraft,
  buildAiCommitPatch,
  buildAiProviderPresetFromDraft,
  collectHubProviders,
  createDraftFromAiProviderPreset,
  createEmptyDraft,
  upsertClaudeProfile,
  upsertCodexProvider,
  upsertGatewayProvider,
  upsertLocalAgentModel,
  type HubDraft,
  type HubProtocol,
  type HubProvider,
  type HubTarget,
} from './modelHub/modelHub'

const targetIcon: Record<HubTarget, React.ComponentType<{ className?: string; strokeWidth?: string | number }>> = {
  gateway: Router,
  claude: Bot,
  codex: KeyRound,
  'local-agent': Boxes,
  'ai-commit': Sparkles,
}

type SettingsModelHubPanelProps = {
  gatewayDetails?: ReactNode
  initialAdvancedOpen?: boolean
}

function toTestProtocol(protocol: string): AiConnectionTestProtocol {
  if (protocol === 'openai_responses' || protocol === 'anthropic_messages') return protocol
  return 'openai_chat'
}

function SettingsModelHubPanel({ gatewayDetails, initialAdvancedOpen = false }: SettingsModelHubPanelProps) {
  const { t } = useI18n()
  const config = useAppStore((s) => s.config)
  const setClaudeRuntimeProfiles = useAppStore((s) => s.setClaudeRuntimeProfiles)
  const setAiCommitConfig = useAppStore((s) => s.setAiCommitConfig)
  const loadCodexSettings = useAppStore((s) => s.loadCodexSettings)
  const saveCodexSettings = useAppStore((s) => s.saveCodexSettings)
  const localAgentConfig = useAppStore((s) => s.localAgentConfig)
  const loadLocalAgentConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const saveLocalAgentConfig = useAppStore((s) => s.saveLocalAgentConfig)
  const setAiProviderPresets = useAppStore((s) => s.setAiProviderPresets)
  const [gatewayConfig, setGatewayConfig] = useState(() => config.aiGateway ?? null)
  const [codexSnapshot, setCodexSnapshot] = useState<CodexSettingsSnapshot | null>(() => Object.values(config.codexSettingsSnapshots ?? {})[0] ?? null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [draft, setDraft] = useState<HubDraft>(() => createEmptyDraft())
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<HubProvider | null>(null)
  const [tests, setTests] = useState<Record<string, AiConnectionTestResult | 'running'>>({})
  const [advancedOpen, setAdvancedOpen] = useState(initialAdvancedOpen)
  const [draftPresetId, setDraftPresetId] = useState('')
  const [savingPreset, setSavingPreset] = useState(false)
  const [deletePreset, setDeletePreset] = useState<AiProviderPreset | null>(null)

  const runTest = useCallback(async (provider: HubProvider) => {
    setTests((current) => ({ ...current, [provider.key]: 'running' }))
    try {
      const result = await window.electronAPI.testAiConnection({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        apiKeyEnv: provider.apiKeyEnv,
        model: provider.model,
        protocol: toTestProtocol(provider.protocol),
      })
      setTests((current) => ({ ...current, [provider.key]: result }))
    } catch (testError) {
      setTests((current) => ({
        ...current,
        [provider.key]: { ok: false, error: testError instanceof Error ? testError.message : String(testError), durationMs: 0 },
      }))
    }
  }, [])

  const refresh = useCallback(async () => {
    const [gateway, snapshot] = await Promise.all([window.electronAPI.getAiGatewayConfig().catch(() => null), loadCodexSettings().catch(() => null), loadLocalAgentConfig().catch(() => null)])
    setGatewayConfig(gateway)
    setCodexSnapshot(snapshot)
    return { gateway, snapshot }
  }, [loadCodexSettings, loadLocalAgentConfig])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const providers = useMemo(() => collectHubProviders({ gateway: gatewayConfig, claudeProfiles: config.claudeRuntimeProfiles ?? [], codexSnapshot, localAgent: localAgentConfig, aiCommit: config.aiCommit }), [gatewayConfig, config.claudeRuntimeProfiles, codexSnapshot, localAgentConfig, config.aiCommit])

  const customPresets = useMemo(() => normalizeAiProviderPresets(config.aiProviderPresets), [config.aiProviderPresets])
  const presetLibrary = useMemo(() => listAiProviderPresets(customPresets), [customPresets])
  const draftPreset = useMemo(() => findAiProviderPreset(presetLibrary, draftPresetId), [draftPresetId, presetLibrary])
  const presetOptions = useMemo<SelectOption[]>(() => presetLibrary.map((preset) => ({ value: preset.id, label: `${preset.builtin ? t('settings.modelHub.presetBuiltin') : t('settings.modelHub.presetCustom')} · ${preset.name}` })), [presetLibrary, t])

  const testableProviders = useMemo(() => providers.filter((provider) => provider.baseUrl.trim() && provider.model.trim()), [providers])

  const handleTestAll = async () => {
    await Promise.all(testableProviders.map((provider) => runTest(provider)))
  }

  const targetLabels = useMemo<Record<HubTarget, string>>(
    () => ({
      gateway: t('settings.modelHub.targets.gateway'),
      claude: t('settings.modelHub.targets.claude'),
      codex: t('settings.modelHub.targets.codex'),
      'local-agent': t('settings.modelHub.targets.localAgent'),
      'ai-commit': t('settings.modelHub.targets.aiCommit'),
    }),
    [t],
  )

  const openCreate = (preset?: AiProviderPreset) => {
    setDraft(preset ? createDraftFromAiProviderPreset(preset) : createEmptyDraft())
    setDraftPresetId(preset?.id ?? '')
    setError(null)
    setEditorOpen(true)
  }

  const openEdit = (provider: HubProvider) => {
    setDraft({
      target: provider.target,
      id: provider.id,
      name: provider.name,
      protocol: (provider.protocol || 'openai_chat') as HubProtocol,
      baseUrl: provider.baseUrl,
      apiKey: '',
      model: provider.model,
      targets: [provider.target],
    })
    setDraftPresetId('')
    setError(null)
    setEditorOpen(true)
  }

  const toggleDraftTarget = (target: HubTarget) => {
    setDraft((current) => ({
      ...current,
      targets: current.targets.includes(target) ? current.targets.filter((item) => item !== target) : [...current.targets, target],
    }))
  }

  const handleSave = async () => {
    if (!draft.name.trim() || !draft.baseUrl.trim()) {
      setError(t('settings.modelHub.nameAndBaseUrlRequired'))
      return
    }
    setSaving(true)
    setError(null)
    const done: string[] = []
    const failed: string[] = []
    const track = async (target: HubTarget, work: () => Promise<unknown>) => {
      try {
        await work()
        done.push(targetLabels[target])
      } catch (saveError) {
        failed.push(`${targetLabels[target]}: ${saveError instanceof Error ? saveError.message : String(saveError)}`)
      }
    }

    try {
      for (const target of draft.targets) {
        if (target === 'gateway') {
          const current = gatewayConfig ?? (await window.electronAPI.getAiGatewayConfig().catch(() => null))
          if (!current) {
            failed.push(targetLabels.gateway)
          } else {
            await track(target, async () => {
              const result = await window.electronAPI.saveAiGatewayConfig(upsertGatewayProvider(current, draft))
              setGatewayConfig(result.config)
            })
          }
        } else if (target === 'claude') {
          await track(target, () => {
            const next = upsertClaudeProfile(config.claudeRuntimeProfiles ?? [], draft)
            return setClaudeRuntimeProfiles(next.profiles, next.activeProfileId)
          })
        } else if (target === 'codex') {
          await track(target, async () => {
            const snapshot = codexSnapshot ?? (await loadCodexSettings())
            const result = await saveCodexSettings(upsertCodexProvider(snapshot, draft))
            setCodexSnapshot(result)
          })
        } else if (target === 'local-agent') {
          await track(target, async () => {
            const base = localAgentConfig ?? (await loadLocalAgentConfig())
            await saveLocalAgentConfig(upsertLocalAgentModel(base, draft))
          })
        } else if (target === 'ai-commit') {
          await track(target, () => setAiCommitConfig(buildAiCommitPatch(config.aiCommit, draft)))
        }
      }
      await refresh()
      setEditorOpen(false)
      if (failed.length === 0) {
        setNotice(t('settings.modelHub.saved', { count: done.length, targets: done.join(' / ') }))
      } else if (done.length > 0) {
        setNotice(t('settings.modelHub.savedPartial', { targets: done.join(' / '), failed: failed.join('; ') }))
      } else {
        setError(failed.join('; '))
      }
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    setError(null)
    try {
      if (target.target === 'gateway' && gatewayConfig) {
        const next = { ...gatewayConfig, providers: gatewayConfig.providers.filter((provider) => provider.id !== target.id) }
        const result = await window.electronAPI.saveAiGatewayConfig(next)
        setGatewayConfig(result.config)
      } else if (target.target === 'claude') {
        const profiles = (config.claudeRuntimeProfiles ?? []).filter((profile) => profile.id !== target.id)
        await setClaudeRuntimeProfiles(profiles, profiles[0]?.id ?? '')
      } else if (target.target === 'codex' && codexSnapshot) {
        const providersNext = { ...codexSnapshot.config.modelProviders }
        delete providersNext[target.id]
        await saveCodexSettings({ providerApiKeys: codexSnapshot.providerApiKeys, config: { ...codexSnapshot.config, modelProviders: providersNext } })
      } else if (target.target === 'local-agent' && localAgentConfig) {
        const models = localAgentConfig.models.filter((model) => model.id !== target.id)
        await saveLocalAgentConfig({ ...localAgentConfig, models, activeModelId: localAgentConfig.activeModelId === target.id ? models[0]?.id : localAgentConfig.activeModelId })
      }
      await refresh()
      setNotice(t('settings.modelHub.deleted'))
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : String(deleteError))
    }
  }

  const handleSaveAsPreset = async () => {
    if (!draft.name.trim() || !draft.baseUrl.trim()) {
      setError(t('settings.modelHub.nameAndBaseUrlRequired'))
      return
    }
    setSavingPreset(true)
    setError(null)
    try {
      const normalizedName = draft.name.trim().toLowerCase()
      const matched = customPresets.find((preset) => preset.id === draftPresetId) ?? customPresets.find((preset) => preset.name.toLowerCase() === normalizedName)
      const preset = buildAiProviderPresetFromDraft(draft, matched)
      await setAiProviderPresets(mergeAiProviderPreset(customPresets, preset))
      setDraftPresetId(preset.id)
      setNotice(t('settings.modelHub.presetSaved', { name: preset.name }))
    } catch (presetError) {
      setError(presetError instanceof Error ? presetError.message : String(presetError))
    } finally {
      setSavingPreset(false)
    }
  }

  const handleDeletePreset = async () => {
    if (!deletePreset) return
    const target = deletePreset
    setDeletePreset(null)
    setError(null)
    try {
      await setAiProviderPresets(removeAiProviderPreset(customPresets, target.id))
      if (draftPresetId === target.id) setDraftPresetId('')
      setNotice(t('settings.modelHub.presetRemoved'))
    } catch (presetError) {
      setError(presetError instanceof Error ? presetError.message : String(presetError))
    }
  }

  return (
    <div className="space-y-8">
      <div>
        <p className="section-label mb-3">{t('settings.modelHub.kicker')}</p>
        <h2 className="text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">{t('settings.modelHub.title')}</h2>
        <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.description')}</p>
      </div>

      <section className="surface-card rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settings.modelHub.providersTitle')}</h3>
            <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.providersDescription')}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => void handleTestAll()} disabled={testableProviders.length === 0}>
              <Play className="h-4 w-4" />
              {t('settings.modelHub.testAll')}
            </Button>
            <Button onClick={() => openCreate()}>
              <Plus className="h-4 w-4" />
              {t('settings.modelHub.newProvider')}
            </Button>
          </div>
        </div>

        {notice && <p className="mt-4 rounded-[16px] bg-[color:var(--color-success-background)]/60 px-4 py-3 text-xs leading-5 text-[color:var(--color-success)]">{notice}</p>}
        {error && <p className="mt-4 rounded-[16px] bg-[color:var(--color-destructive-background)]/60 px-4 py-3 text-xs leading-5 text-[color:var(--color-destructive)]">{error}</p>}

        {providers.length === 0 ? (
          <p className="mt-6 rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-6 text-center text-sm text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.empty')}</p>
        ) : (
          <div className="mt-5 flex max-h-[480px] flex-col gap-2.5 overflow-y-auto overscroll-contain pr-1.5">
            {providers.map((provider) => {
              const Icon = targetIcon[provider.target]
              return (
                <div key={provider.key} className="flex flex-wrap items-center gap-3 rounded-[18px] border px-4 py-3" style={{ borderColor: 'var(--color-border)' }}>
                  <span className="quiet-control inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[12px] text-[color:var(--color-muted-foreground)]">
                    <Icon className="h-4 w-4" strokeWidth={1.8} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-[color:var(--color-foreground)]">{provider.name}</p>
                      <span className="rounded-full bg-[color:var(--color-background-sunken)]/80 px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{targetLabels[provider.target]}</span>
                      {provider.protocol && <span className="rounded-full bg-[color:var(--color-background-sunken)]/80 px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{provider.protocol}</span>}
                    </div>
                    <p className="mt-1 truncate text-xs leading-5 text-[color:var(--color-muted-foreground)]">
                      {provider.model ? `${provider.model} · ` : ''}
                      {provider.baseUrl || '—'}
                    </p>
                  </div>
                  <span className={`text-[11px] ${provider.hasKey ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-muted-foreground)]'}`}>{provider.hasKey ? t('settings.modelHub.keySet') : t('settings.modelHub.keyMissing')}</span>
                  <div className="flex items-center gap-1.5">
                    {(() => {
                      const test = tests[provider.key]
                      const isRunning = test === 'running'
                      const result = isRunning ? null : (test ?? null)
                      const testable = Boolean(provider.baseUrl.trim() && provider.model.trim())
                      const statusIcon = isRunning ? <LoaderCircle className="h-4 w-4 animate-spin text-[color:var(--color-primary)]" /> : result?.ok ? <CheckCircle2 className="h-4 w-4 text-[color:var(--color-success)]" /> : result ? <CircleAlert className="h-4 w-4 text-[color:var(--color-destructive)]" /> : null
                      return (
                        <button
                          type="button"
                          disabled={!testable}
                          onClick={() => void runTest(provider)}
                          title={result ? (result.ok ? `${result.statusCode ?? ''} · ${result.durationMs}ms` : (result.error ?? '')) : t('settings.modelHub.test')}
                          className="button-interactive quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium text-[color:var(--color-muted-foreground)] disabled:opacity-50"
                        >
                          {statusIcon ?? <Play className="h-3.5 w-3.5" />}
                          {result ? (result.ok ? `${result.durationMs}ms` : t('settings.modelHub.testFailed')) : t('settings.modelHub.test')}
                        </button>
                      )
                    })()}
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(provider)} aria-label={t('settings.modelHub.edit')}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    {provider.deletable && (
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-[color:var(--color-destructive)]" onClick={() => setDeleteTarget(provider)} aria-label={t('settings.modelHub.delete')}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <AiProviderPresetLibrary presets={presetLibrary} onApply={(preset) => openCreate(preset)} onDelete={(preset) => setDeletePreset(preset)} />

      {gatewayDetails && (
        <section className="surface-card rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
          <button type="button" onClick={() => setAdvancedOpen((current) => !current)} className="button-interactive flex w-full items-center justify-between gap-4 text-left">
            <div>
              <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settings.modelHub.advancedTitle')}</h3>
              <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.advancedDescription')}</p>
            </div>
            <ChevronDown className={`h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${advancedOpen ? 'rotate-180' : ''}`} strokeWidth={1.8} />
          </button>
          {advancedOpen && <div className="mt-6">{gatewayDetails}</div>}
        </section>
      )}

      <ModalShell open={editorOpen} onClose={() => setEditorOpen(false)} widthClassName="max-w-[560px]" ariaLabel={draft.target ? t('settings.modelHub.editProvider') : t('settings.modelHub.newProvider')}>
        <div className="px-5 py-5">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{draft.target ? t('settings.modelHub.editProvider') : t('settings.modelHub.newProvider')}</h2>
          <div className="mt-4 space-y-3">
            <div className="rounded-[16px] border px-3 py-2.5" style={{ borderColor: 'var(--color-border)' }}>
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.modelHub.presetSelectLabel')}</span>
              <Select
                ariaLabel={t('settings.modelHub.presetSelectLabel')}
                value={draftPresetId}
                options={presetOptions}
                placeholder={t('settings.modelHub.presetSelectPlaceholder')}
                disabled={savingPreset}
                onChange={(value) => {
                  const preset = findAiProviderPreset(presetLibrary, value)
                  if (!preset) return
                  setDraft((current) => applyAiProviderPresetToDraft(current, preset))
                  setDraftPresetId(preset.id)
                }}
              />
              <p className="mt-1.5 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.presetSelectHint')}</p>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.modelHub.name')}</span>
              <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.modelHub.protocol')}</span>
                <Select
                  ariaLabel={t('settings.modelHub.protocol')}
                  value={draft.protocol}
                  options={[
                    { value: 'openai_chat', label: 'openai_chat' },
                    { value: 'openai_responses', label: 'openai_responses' },
                    { value: 'anthropic_messages', label: 'anthropic_messages' },
                  ]}
                  onChange={(value) => setDraft({ ...draft, protocol: value as HubProtocol })}
                />
              </label>
              <div className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.modelHub.model')}</span>
                <Input value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} placeholder="gpt-5.2 / deepseek-v4-pro…" />
                {draftPreset && draftPreset.models.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.presetModelsHint')}</span>
                    {draftPreset.models.map((model) => {
                      const active = draft.model === model
                      return (
                        <button
                          key={model}
                          type="button"
                          onClick={() => setDraft((current) => ({ ...current, model }))}
                          className={`button-interactive rounded-full px-2.5 py-1 text-[11px] ${active ? 'text-[color:var(--color-primary-foreground)]' : 'quiet-control text-[color:var(--color-muted-foreground)]'}`}
                          style={active ? { background: 'var(--color-primary)' } : undefined}
                        >
                          {model}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">Base URL</span>
              <Input value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} placeholder="https://api.example.com/v1" />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[16px] border px-3 py-2" style={{ borderColor: 'var(--color-border)' }}>
              <p className="min-w-0 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.modelHub.presetSaveHint')}</p>
              <Button variant="outline" className="h-8 rounded-full px-3 text-[11px]" onClick={() => void handleSaveAsPreset()} loading={savingPreset} disabled={saving || savingPreset}>
                <BookmarkPlus className="h-3.5 w-3.5" />
                {t('settings.modelHub.presetSaveCurrent')}
              </Button>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">API Key</span>
              <Input type="password" value={draft.apiKey} onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} placeholder={t('settings.modelHub.apiKeyKeepPlaceholder')} />
            </label>
            <div>
              <span className="mb-2 block text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.modelHub.dispatchTargets')}</span>
              <div className="flex flex-wrap gap-2">
                {HUB_TARGETS.map((target) => {
                  const active = draft.targets.includes(target)
                  return (
                    <button
                      key={target}
                      type="button"
                      onClick={() => toggleDraftTarget(target)}
                      className={`button-interactive inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium ${active ? 'text-[color:var(--color-primary-foreground)]' : 'quiet-control text-[color:var(--color-muted-foreground)]'}`}
                      style={active ? { background: 'var(--color-primary)' } : undefined}
                    >
                      <Check className={`h-3.5 w-3.5 ${active ? '' : 'opacity-0'}`} />
                      {targetLabels[target]}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditorOpen(false)} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void handleSave()} loading={saving} disabled={saving}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </ModalShell>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
        ariaLabel={t('settings.modelHub.delete')}
        title={t('settings.modelHub.delete')}
        description={deleteTarget ? t('settings.modelHub.deleteConfirm', { name: deleteTarget.name, target: targetLabels[deleteTarget.target] }) : ''}
        confirmLabel={t('settings.modelHub.delete')}
        confirmVariant="destructive"
      />

      <ConfirmDialog
        open={Boolean(deletePreset)}
        onClose={() => setDeletePreset(null)}
        onConfirm={() => void handleDeletePreset()}
        ariaLabel={t('settings.modelHub.presetDeleteConfirmTitle')}
        title={t('settings.modelHub.presetDeleteConfirmTitle')}
        description={deletePreset ? t('settings.modelHub.presetDeleteConfirm', { name: deletePreset.name }) : ''}
        confirmLabel={t('common.delete')}
        confirmVariant="destructive"
      />
    </div>
  )
}

export { SettingsModelHubPanel }
