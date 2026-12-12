import { Loader2, Pencil, RefreshCw, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { GitProjectConfigEntry, GitProjectConfigKey, GitProjectConfigSnapshot } from '../../../shared/types'
import { ModalShell } from '../../components/ModalShell'
import { Input } from '../../components/ui/input'
import { useI18n } from '../../i18n'

type DetailGitProjectConfigCardProps = {
  enabled: boolean
  repoRoot: string
}

type Drafts = Record<GitProjectConfigKey, string>

const CONFIG_KEYS: GitProjectConfigKey[] = ['user.name', 'user.email', 'remote.origin.url', 'core.autocrlf']
const AUTOCRLF_OPTIONS = ['input', 'true', 'false'] as const

const EMPTY_DRAFTS: Drafts = { 'user.name': '', 'user.email': '', 'remote.origin.url': '', 'core.autocrlf': '' }

function draftsFromSnapshot(snapshot: GitProjectConfigSnapshot | null): Drafts {
  const next: Drafts = { ...EMPTY_DRAFTS }
  for (const entry of snapshot?.entries ?? []) next[entry.key] = entry.value
  return next
}

export function DetailGitProjectConfigCard({ enabled, repoRoot }: DetailGitProjectConfigCardProps) {
  const { t } = useI18n()
  const [snapshot, setSnapshot] = useState<GitProjectConfigSnapshot | null>(null)
  const [drafts, setDrafts] = useState<Drafts>(EMPTY_DRAFTS)
  const [loading, setLoading] = useState(false)
  const [savingKey, setSavingKey] = useState<GitProjectConfigKey | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const requestSeqRef = useRef(0)

  const labels: Record<GitProjectConfigKey, string> = {
    'user.name': t('detail.gitConfigUserName'),
    'user.email': t('detail.gitConfigUserEmail'),
    'remote.origin.url': t('detail.gitConfigOriginUrl'),
    'core.autocrlf': t('detail.gitConfigAutoCrlf'),
  }

  const load = async (repo: string, options?: { silent?: boolean }) => {
    const seq = ++requestSeqRef.current
    if (!options?.silent) setLoading(true)
    setError(null)
    try {
      const result = await window.electronAPI.getGitProjectConfig(repo)
      if (seq !== requestSeqRef.current) return
      setSnapshot(result)
      setDrafts(draftsFromSnapshot(result))
      if (result.error) setError(result.error)
    } catch (loadError) {
      if (seq !== requestSeqRef.current) return
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (!enabled || !repoRoot) {
      requestSeqRef.current += 1
      setSnapshot(null)
      setDrafts(EMPTY_DRAFTS)
      setLoading(false)
      setEditing(false)
      return
    }
    void load(repoRoot)
  }, [enabled, repoRoot])

  const save = async (key: GitProjectConfigKey, value: string) => {
    if (!repoRoot || savingKey) return
    const trimmed = value.trim()
    const current = snapshot?.entries.find((entry) => entry.key === key)
    if (trimmed === (current?.value ?? '')) return

    setSavingKey(key)
    setError(null)
    try {
      const result = await window.electronAPI.setGitProjectConfig({ repoRoot, key, value: trimmed || null })
      if (!result.ok) {
        setError(result.error || t('detail.gitConfigSaveFailed'))
        return
      }
      if (result.snapshot) {
        setSnapshot(result.snapshot)
        setDrafts(draftsFromSnapshot(result.snapshot))
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setSavingKey(null)
    }
  }

  const entryByKey = new Map<GitProjectConfigKey, GitProjectConfigEntry>((snapshot?.entries ?? []).map((entry) => [entry.key, entry]))

  const renderSummaryRow = (key: GitProjectConfigKey) => {
    const entry = entryByKey.get(key)
    const isLocal = entry?.localValue !== null && entry?.localValue !== undefined
    return (
      <div key={key} className="flex min-w-0 items-center gap-2">
        <span className="w-[52px] shrink-0 text-[10.5px] text-[color:var(--color-muted-foreground)]">{labels[key]}</span>
        <span className={`min-w-0 flex-1 truncate font-mono text-[11px] ${entry?.value ? 'text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]/75'}`} title={entry?.value || undefined}>
          {entry?.value || t('detail.gitConfigEmptyValue')}
        </span>
        {isLocal && <span className="shrink-0 rounded-full bg-[color:var(--color-primary)]/10 px-1.5 py-px text-[9px] font-medium text-[color:var(--color-primary)]">{t('detail.gitConfigLocalBadge')}</span>}
      </div>
    )
  }

  const renderEditorRow = (key: GitProjectConfigKey) => {
    const entry = entryByKey.get(key)
    const draft = drafts[key]
    const busy = savingKey === key
    const isLocal = Boolean(entry?.localValue)
    const isAutoCrlf = key === 'core.autocrlf'

    return (
      <div key={key} className="min-w-0">
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-[11px] font-medium text-[color:var(--color-foreground)]">{labels[key]}</p>
          <div className="flex shrink-0 items-center gap-1">
            {busy ? (
              <Loader2 className="h-3 w-3 animate-spin text-[color:var(--color-muted-foreground)]" />
            ) : (
              <>
                <span className={`rounded-full px-1.5 py-px text-[9.5px] font-medium ${isLocal ? 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)]/80'}`}>{isLocal ? t('detail.gitConfigLocalBadge') : t('detail.gitConfigInherited')}</span>
                {isLocal && (
                  <button
                    type="button"
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                    onClick={() => void save(key, '')}
                    title={t('detail.gitConfigReset')}
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {isAutoCrlf ? (
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              className={`h-7 rounded-full px-2 text-[10.5px] transition-colors ${entry?.localValue === null ? 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'}`}
              disabled={busy}
              onClick={() => void save(key, '')}
              title={t('detail.gitConfigInheritOption')}
            >
              {t('detail.gitConfigInheritOption')}
            </button>
            {AUTOCRLF_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`h-7 rounded-full px-2 font-mono text-[10.5px] transition-colors ${entry?.localValue === option ? 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                disabled={busy}
                onClick={() => void save(key, option)}
              >
                {option}
              </button>
            ))}
            <span className="ml-auto truncate text-[9.5px] text-[color:var(--color-muted-foreground)]/80" title={t('detail.gitConfigAutoCrlfHint')}>
              {entry?.value || t('detail.gitConfigEmptyValue')}
            </span>
          </div>
        ) : (
          <Input
            className="mt-1 h-8 rounded-[10px] px-2.5 font-mono"
            disabled={busy}
            onBlur={() => void save(key, draft)}
            onChange={(event) => {
              const value = event.target.value
              setDrafts((prev) => ({ ...prev, [key]: value }))
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
            placeholder={key === 'remote.origin.url' ? t('detail.gitConfigEmptyOrigin') : t('detail.gitConfigEmptyValue')}
            textSize={11.5}
            value={draft}
          />
        )}
      </div>
    )
  }

  return (
    <>
      <section className="project-flush-rail-card shrink-0 rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex min-w-0 items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <p className="text-[12px] font-semibold text-[color:var(--color-foreground)]">{t('detail.gitConfigTitle')}</p>
              <p className="truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.gitConfigDescription')}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
              disabled={!enabled || loading || Boolean(savingKey)}
              onClick={() => {
                if (repoRoot) void load(repoRoot)
              }}
              title={t('detail.gitConfigRefresh')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
              disabled={!enabled || loading}
              onClick={() => setEditing(true)}
              title={t('detail.gitConfigEdit')}
            >
              <Pencil className="h-3 w-3" />
              {t('detail.gitConfigEdit')}
            </button>
          </div>
        </div>

        {error && !editing && (
          <p className="mt-2 truncate rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-2.5 py-1.5 text-[10px] leading-4 text-[color:var(--color-destructive)]" title={error}>
            {error}
          </p>
        )}

        {!enabled ? (
          <p className="mt-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.gitConfigUnavailable')}</p>
        ) : loading && !snapshot ? (
          <div className="mt-2 space-y-1.5">
            {CONFIG_KEYS.map((key) => (
              <div key={key} className="flex items-center gap-2">
                <div className="git-panel-skeleton h-2.5 w-[52px] rounded" />
                <div className="git-panel-skeleton h-2.5 flex-1 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-2 space-y-1.5">{CONFIG_KEYS.map(renderSummaryRow)}</div>
        )}
      </section>

      <ModalShell open={editing} onClose={() => setEditing(false)} widthClassName="max-w-[480px]" baseZIndex={1160} ariaLabel={t('detail.gitConfigTitle')}>
        <div className="mb-3 flex items-start gap-2">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
            <SlidersHorizontal className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="section-label mb-1">{t('detail.gitConfigTitle')}</p>
            <p className="text-[11.5px] leading-4 text-[color:var(--color-muted-foreground)]">
              {t('detail.gitConfigDescription')} · {t('detail.gitConfigPathHint')}
            </p>
          </div>
        </div>

        {error && <p className="mb-2 rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-2.5 py-1.5 text-[10.5px] leading-4 text-[color:var(--color-destructive)]">{error}</p>}

        <div className="space-y-2.5">{CONFIG_KEYS.map(renderEditorRow)}</div>

        <div className="mt-4 flex items-center justify-end">
          <button type="button" className="inline-flex h-9 items-center justify-center rounded-full bg-primary px-4 text-xs font-medium text-[color:var(--color-primary-foreground)] transition-colors hover:bg-primary-hover" onClick={() => setEditing(false)}>
            {t('common.close')}
          </button>
        </div>
      </ModalShell>
    </>
  )
}
