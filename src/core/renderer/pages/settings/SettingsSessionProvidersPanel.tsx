import { Boxes, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import { useI18n } from '../../i18n'

export function SettingsSessionProvidersPanel() {
  const { t } = useI18n()
  const [providers, setProviders] = useState<AgentHistoryProviderInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      setProviders(await window.electronAPI.listAgentHistoryProviders())
    } catch {
      setProviders([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const toggle = async (id: string, enabled: boolean) => {
    setBusyId(id)
    try {
      const result = await window.electronAPI.setAgentHistoryProviderEnabled({ id, enabled })
      if (result.ok) setProviders(result.providers)
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (id: string) => {
    setBusyId(id)
    try {
      const result = await window.electronAPI.removeAgentHistoryProvider({ id })
      if (result.ok) setProviders(result.providers)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="surface-card rounded-[22px] p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-[color:var(--color-foreground)]">
              <Boxes className="h-4 w-4 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              {t('settings.sessionProviders.title')}
            </h2>
            <p className="mt-1.5 text-[13px] leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.sessionProviders.description')}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" className="quiet-control inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={reload}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('agentHistory.refresh')}
            </button>
            <button type="button" className="quiet-control inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => void window.electronAPI.openAgentHistoryProvidersDir()}>
              <FolderOpen className="h-3.5 w-3.5" />
              {t('settings.sessionProviders.openDir')}
            </button>
          </div>
        </div>

        <ul className="mt-4 flex flex-col gap-2">
          {providers.map((provider) => (
            <li key={`${provider.id}:${provider.file ?? 'builtin'}`} className="rounded-[16px] border border-[color:var(--color-border)]/70 bg-[color:var(--color-card)]/70 px-4 py-3">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-[color:var(--color-foreground)]">
                    <span className="truncate">{provider.name}</span>
                    <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{provider.builtin ? t('settings.sessionProviders.builtin') : provider.file}</span>
                    {!provider.builtin && (
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${provider.enabled ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'bg-[color:var(--color-muted)]/60 text-[color:var(--color-muted-foreground)]'}`}>
                        {provider.enabled ? t('settings.sessionProviders.enabled') : t('settings.sessionProviders.disabled')}
                      </span>
                    )}
                  </p>
                  {provider.invalidReason && <p className="mt-1 text-[11px] text-[color:var(--color-destructive)]">{t('settings.sessionProviders.invalid', { reason: provider.invalidReason })}</p>}
                </div>
                {!provider.builtin && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="quiet-control rounded-full px-3 py-1 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
                      disabled={busyId === provider.id || Boolean(provider.invalidReason)}
                      onClick={() => void toggle(provider.id, !provider.enabled)}
                    >
                      {provider.enabled ? t('settings.sessionProviders.disable') : t('settings.sessionProviders.enable')}
                    </button>
                    <button
                      type="button"
                      className="quiet-control inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
                      disabled={busyId === provider.id}
                      title={t('settings.sessionProviders.remove')}
                      onClick={() => void remove(provider.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
          {!loading && providers.length === 0 && <li className="px-2 py-6 text-center text-sm text-[color:var(--color-muted-foreground)]">{t('settings.sessionProviders.empty')}</li>}
        </ul>

        <p className="mt-4 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]/80">{t('settings.sessionProviders.installHint')}</p>
      </section>
    </div>
  )
}
