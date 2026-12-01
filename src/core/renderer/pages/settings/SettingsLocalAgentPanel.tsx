import { Check, Download, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { LocalAgentConfig, LocalAgentImportSource, LocalAgentModelConfig } from '../../../shared/localAgent/types'
import { MAX_LOCAL_AGENT_CONTEXT_WINDOW, MIN_LOCAL_AGENT_CONTEXT_WINDOW } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ModalShell } from '../../components/ModalShell'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'

type ModelDraft = {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  apiKeyEnv: string
  model: string
  temperature: string
  contextWindow: string
  enabled: boolean
  source: LocalAgentModelConfig['source']
  importedFrom?: string
}

function draftFromModel(model: LocalAgentModelConfig | null): ModelDraft {
  return {
    id: model?.id ?? `local-${Date.now()}`,
    name: model?.name ?? '',
    baseUrl: model?.baseUrl ?? '',
    apiKey: model?.apiKey ?? '',
    apiKeyEnv: model?.apiKeyEnv ?? '',
    model: model?.model ?? '',
    temperature: model?.temperature !== undefined ? String(model.temperature) : '',
    contextWindow: model?.contextWindow !== undefined ? String(model.contextWindow) : '',
    enabled: model?.enabled !== false,
    source: model?.source ?? 'manual',
    importedFrom: model?.importedFrom,
  }
}

export function SettingsLocalAgentPanel() {
  const { t } = useI18n()
  const config = useAppStore((s) => s.localAgentConfig)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const saveConfig = useAppStore((s) => s.saveLocalAgentConfig)
  const importModels = useAppStore((s) => s.importLocalAgentModels)
  const [editorOpen, setEditorOpen] = useState(false)
  const [draft, setDraft] = useState<ModelDraft>(() => draftFromModel(null))
  const [deleteTarget, setDeleteTarget] = useState<LocalAgentModelConfig | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [maxSteps, setMaxSteps] = useState(String(config.maxSteps))
  const [notice, setNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState<LocalAgentImportSource | null>(null)

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  useEffect(() => {
    setMaxSteps(String(config.maxSteps))
  }, [config.maxSteps])

  const modelOptions = useMemo(() => config.models.map((model) => ({ value: model.id, label: model.name || model.model || model.id })), [config.models])

  const persist = useCallback(
    async (next: LocalAgentConfig) => {
      await saveConfig(next)
      setNotice(t('localAgent.settings.saved'))
    },
    [saveConfig, t],
  )

  const openNew = () => {
    setDraft(draftFromModel(null))
    setEditorOpen(true)
    setNotice(null)
  }

  const openEdit = (model: LocalAgentModelConfig) => {
    setDraft(draftFromModel(model))
    setEditorOpen(true)
    setNotice(null)
  }

  const handleSaveDraft = async () => {
    if (!draft.baseUrl.trim() || !draft.model.trim()) {
      setNotice(t('localAgent.settings.missingFields'))
      return
    }
    const temperature = Number(draft.temperature)
    const contextWindow = Number(draft.contextWindow)
    const model: LocalAgentModelConfig = {
      id: draft.id,
      name: draft.name.trim() || draft.model.trim(),
      protocol: 'openai_chat',
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey.trim() || undefined,
      apiKeyEnv: draft.apiKeyEnv.trim() || undefined,
      model: draft.model.trim(),
      temperature: Number.isFinite(temperature) && draft.temperature.trim() ? Math.min(2, Math.max(0, temperature)) : undefined,
      contextWindow: draft.contextWindow.trim() && Number.isFinite(contextWindow) ? Math.min(MAX_LOCAL_AGENT_CONTEXT_WINDOW, Math.max(MIN_LOCAL_AGENT_CONTEXT_WINDOW, Math.trunc(contextWindow))) : undefined,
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
      setNotice(`${t('localAgent.settings.importResult', { count: String(result.imported.length) })}${skipped}`)
    } finally {
      setImporting(null)
    }
  }

  const commitMaxSteps = async () => {
    const value = Math.min(100, Math.max(1, Math.trunc(Number(maxSteps) || config.maxSteps)))
    setMaxSteps(String(value))
    if (value !== config.maxSteps) await persist({ ...config, maxSteps: value })
  }

  const handleCommandPolicy = async (policy: LocalAgentConfig['commandPolicy']) => {
    if (policy === config.commandPolicy) return
    await persist({ ...config, commandPolicy: policy })
  }

  return (
    <div className="space-y-8">
      <div>
        <p className="section-label mb-3">{t('localAgent.settings.kicker')}</p>
        <h2 className="text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">{t('localAgent.settings.title')}</h2>
        <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.description')}</p>
      </div>

      {notice ? <div className="quiet-control inline-flex rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)]">{notice}</div> : null}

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
          <div className="mt-3 space-y-2">
            {config.models.map((model) => {
              const active = config.activeModelId === model.id
              const enabled = model.enabled !== false
              return (
                <div key={model.id} className={`flex flex-wrap items-center gap-3 rounded-[18px] border px-4 py-3 ${active ? 'border-[color:var(--color-primary)]/30 bg-[color:var(--color-card)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-card)]/50'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-[color:var(--color-foreground)]">{model.name || model.model || model.id}</span>
                      <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{model.protocol}</span>
                      {model.source && model.source !== 'manual' ? <span className="rounded-full bg-[color:var(--color-primary)]/10 px-1.5 py-0.5 text-[10px] text-[color:var(--color-primary)]">{model.source === 'import-gateway' ? 'gateway' : 'ai-commit'}</span> : null}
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
            })}
          </div>
        )}
        {modelOptions.length === 0 ? <p className="mt-2 text-[11px] text-[color:var(--color-warning)]">{t('localAgent.settings.noModelsHint')}</p> : null}
      </section>

      <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.writeSafetyTitle')}</h3>
        <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.writeSafetyNote')}</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.maxSteps')}</span>
            <Input
              type="number"
              min={1}
              max={100}
              value={maxSteps}
              onChange={(event) => setMaxSteps(event.target.value)}
              onBlur={() => {
                void commitMaxSteps()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitMaxSteps()
                }
              }}
            />
            <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.maxStepsHint')}</span>
          </label>
          <div>
            <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.commandPolicy')}</span>
            <div className="quiet-control inline-flex items-center gap-1 rounded-full p-1">
              <button
                type="button"
                className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium ${config.commandPolicy === 'ask' ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
                onClick={() => void handleCommandPolicy('ask')}
              >
                {t('localAgent.settings.commandPolicyAsk')}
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
        </div>
      </section>

      <ModalShell open={editorOpen} onClose={() => setEditorOpen(false)} widthClassName="max-w-[560px]" ariaLabel={t('localAgent.settings.editModel')}>
        <div className="max-h-[min(80vh,760px)] overflow-y-auto px-5 py-5">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.settings.editModel')}</h2>
          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.name')}</span>
              <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.baseUrl')}</span>
              <Input value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} placeholder="https://api.deepseek.com" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.modelName')}</span>
              <Input value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })} placeholder="deepseek-chat" />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.apiKey')}</span>
                <Input type="password" value={draft.apiKey} onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} placeholder="sk-..." />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.apiKeyEnv')}</span>
                <Input value={draft.apiKeyEnv} onChange={(event) => setDraft({ ...draft, apiKeyEnv: event.target.value })} placeholder="DEEPSEEK_API_KEY" />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.temperature')}</span>
                <Input type="number" min={0} max={2} step={0.1} value={draft.temperature} onChange={(event) => setDraft({ ...draft, temperature: event.target.value })} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.contextWindow')}</span>
                <Input type="number" min={MIN_LOCAL_AGENT_CONTEXT_WINDOW} max={MAX_LOCAL_AGENT_CONTEXT_WINDOW} step={1000} value={draft.contextWindow} onChange={(event) => setDraft({ ...draft, contextWindow: event.target.value })} placeholder="200000" />
                <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.contextWindowHint')}</span>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.protocol')}</span>
                <Select ariaLabel={t('localAgent.settings.protocol')} value="openai_chat" options={[{ value: 'openai_chat', label: 'openai_chat' }]} onChange={() => undefined} />
                <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.protocolUnsupported')}</span>
              </label>
            </div>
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
