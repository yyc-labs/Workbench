import { Archive, ArchiveRestore, Loader2, PackagePlus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitStashActionKind, GitStashEntry } from '../../../shared/types'
import { ModalShell } from '../../components/ModalShell'
import { Checkbox } from '../../components/ui/checkbox'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import type { GitOperationKind, GitOperationResult } from './detail.types'

type DetailAiCommitStashCardProps = {
  busy: boolean
  enabled: boolean
  hasStash: boolean
  onOperationResult: (result: GitOperationResult) => void
  onRefreshGitSnapshot: () => void
  repoRoot: string
}

type ConfirmState = { entry: GitStashEntry; action: 'pop' | 'drop' }

// 右栏 section 浮层（RailSectionPopover）用 zIndex 9998：卡片内弹窗必须高于它，
// 否则从浮层里点「弹出/删除/暂存」打开的弹窗会被浮层压在下面，看着像没弹出来。
const STASH_MODAL_Z_INDEX = 9999

function formatStashDate(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function DetailAiCommitStashCard({ busy, enabled, hasStash, onOperationResult, onRefreshGitSnapshot, repoRoot }: DetailAiCommitStashCardProps) {
  const { t } = useI18n()
  const [entries, setEntries] = useState<GitStashEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedRef, setSelectedRef] = useState<string | null>(null)
  const [pending, setPending] = useState<{ index: number; action: GitStashActionKind } | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [includeUntracked, setIncludeUntracked] = useState(true)
  const [saving, setSaving] = useState(false)
  const requestSeqRef = useRef(0)

  const load = useCallback(async () => {
    if (!enabled || !repoRoot) {
      requestSeqRef.current += 1
      setEntries([])
      setLoadError(null)
      setLoading(false)
      return
    }
    if (typeof window.electronAPI?.listGitStashes !== 'function') {
      requestSeqRef.current += 1
      setEntries([])
      setLoadError(t('detail.stashListApiUnavailable'))
      setLoading(false)
      return
    }
    const seq = ++requestSeqRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const result = await window.electronAPI.listGitStashes(repoRoot)
      if (seq !== requestSeqRef.current) return
      if (!result.ok) {
        setEntries([])
        setLoadError(result.error || t('detail.stashListLoadFailed'))
        return
      }
      setEntries(result.entries)
    } catch (loadFailure) {
      if (seq !== requestSeqRef.current) return
      setLoadError(loadFailure instanceof Error ? loadFailure.message : String(loadFailure))
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [enabled, repoRoot, t])

  useEffect(() => {
    void load()
  }, [load, hasStash])

  const selectedEntry = entries.find((entry) => entry.ref === selectedRef) ?? entries[0] ?? null
  const actionsDisabled = busy || saving || Boolean(pending) || !selectedEntry
  const pendingAction = pending?.action ?? null
  const confirmRunning = Boolean(pending) && confirm !== null

  const logStashResult = (operation: GitOperationKind, response: { ok: boolean; output: string; error?: string; command?: string; exitCode?: number | null; checkedAt?: number }, options?: { skipped?: boolean }) => {
    onOperationResult({
      repoRoot,
      operation,
      ok: response.ok,
      checkedAt: response.checkedAt ?? Date.now(),
      command: response.command ?? '',
      output: response.output || response.error || '',
      exitCode: response.exitCode ?? null,
      ...(response.ok ? {} : { error: response.error || response.output }),
      ...(options?.skipped ? { skipped: true } : {}),
    })
  }

  // 失败只在 toast 与 Git 日志里反馈，卡片内不再重复提示（列表里那条记录还在本身就是 git 的结果）。
  const reportActionFailure = (actionLabel: string, rawDetail: string) => {
    const detail = (rawDetail || '').replace(/\r/g, '').trim()
    const message = t('detail.stashListActionFailed', { action: actionLabel })
    const preview = detail
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join(' · ')
      .slice(0, 160)
    toast.error(message, { description: preview || undefined, durationMs: 6000 })
  }

  const runAction = async (entry: GitStashEntry, action: GitStashActionKind) => {
    if (!repoRoot || pending) return
    const operation: GitOperationKind = action === 'apply' ? 'stash-apply' : action === 'pop' ? 'stash-pop' : 'stash-drop'
    const actionLabel = action === 'apply' ? t('detail.stashListApply') : action === 'pop' ? t('detail.stashListPop') : t('detail.stashListDrop')
    setPending({ index: entry.index, action })
    // 弹窗挡住的正是用户要看的冲突现场：动作一发起就收起，失败时也不留在屏幕上。
    setConfirm(null)
    try {
      const result = await window.electronAPI.runGitStashAction({ repoRoot, index: entry.index, action })
      logStashResult(operation, result)
      if (!result.ok) reportActionFailure(actionLabel, result.error || result.output)
    } catch (actionError) {
      const message = actionError instanceof Error ? actionError.message : String(actionError)
      logStashResult(operation, { ok: false, output: message, error: message })
      reportActionFailure(actionLabel, message)
    } finally {
      // 成败都刷新：pop 因冲突失败时工作区已被写入冲突，列表与快照都要回到 git 的真实状态。
      await load()
      onRefreshGitSnapshot()
      setPending(null)
    }
  }

  const openSave = () => {
    if (!enabled || !repoRoot || saving) return
    setSaveMessage('')
    setSaveError(null)
    setSaveOpen(true)
  }

  const saveStash = async () => {
    if (!repoRoot || saving) return
    const api = window.electronAPI
    if (typeof api.saveGitStash !== 'function') {
      setSaveOpen(false)
      setLoadError(t('detail.stashListApiUnavailable'))
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const result = await api.saveGitStash({ repoRoot, message: saveMessage.trim() || undefined, includeUntracked })
      logStashResult('stash-save', result, { skipped: !result.created })
      if (!result.ok) {
        setSaveError(result.error || result.output || t('detail.stashListSaveFailed'))
        return
      }
      if (!result.created) {
        setSaveError(t('detail.stashListSaveEmpty'))
        return
      }
      setSaveOpen(false)
      setSaveMessage('')
      await load()
      onRefreshGitSnapshot()
    } catch (saveErrorCaught) {
      const message = saveErrorCaught instanceof Error ? saveErrorCaught.message : String(saveErrorCaught)
      setSaveError(message)
      logStashResult('stash-save', { ok: false, output: message, error: message })
    } finally {
      setSaving(false)
    }
  }

  const actionTitle = (hint: string) => (selectedEntry ? `${t('detail.stashListSelected', { ref: selectedEntry.ref })} · ${hint}` : t('detail.stashListSelectFirst'))

  const actionButtons = [
    { key: 'apply' as const, label: t('detail.stashListApply'), note: t('detail.stashListApplyNote'), hint: t('detail.stashListApplyHint'), icon: ArchiveRestore, danger: false },
    { key: 'pop' as const, label: t('detail.stashListPop'), note: t('detail.stashListPopNote'), hint: t('detail.stashListPopHint'), icon: RotateCcw, danger: false },
    { key: 'drop' as const, label: t('detail.stashListDrop'), note: t('detail.stashListDropNote'), hint: t('detail.stashListDropHint'), icon: Trash2, danger: true },
  ]

  return (
    <>
      <section className="project-flush-rail-card flex min-h-[180px] w-full min-w-0 flex-1 overflow-hidden rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-1.5 border-b border-[color:var(--color-border)] px-3 py-2">
            <Archive className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" />
            <span className="truncate text-[11.5px] font-semibold text-[color:var(--color-foreground)]">{t('detail.stashListTitle')}</span>
            <span className="shrink-0 text-[10.5px] text-[color:var(--color-muted-foreground)]">{enabled ? t('detail.stashListCount', { count: entries.length }) : t('detail.stashListUnavailable')}</span>
            <span className="flex-1" />
            <button
              type="button"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
              disabled={!enabled || saving || Boolean(pending) || busy}
              onClick={openSave}
              title={t('detail.stashListSaveHint')}
              aria-label={t('detail.stashListSaveHint')}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackagePlus className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
              disabled={!enabled || loading || Boolean(pending)}
              onClick={() => {
                void load()
              }}
              title={t('detail.stashListRefresh')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1.5" style={{ overscrollBehavior: 'contain' }}>
            {loadError && (
              <p className="mb-1 truncate rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-2.5 py-1.5 text-[10px] leading-4 text-[color:var(--color-destructive)]" title={loadError}>
                {loadError}
              </p>
            )}
            {!enabled ? (
              <p className="flex h-full items-center justify-center px-2.5 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.stashListUnavailable')}</p>
            ) : loading && entries.length === 0 ? (
              <div className="flex flex-col gap-1.5 px-1 py-1">
                {[0, 1, 2].map((row) => (
                  <div key={row} className="flex items-center gap-2 rounded-[12px] px-2 py-1.5">
                    <div className="git-panel-skeleton h-4 w-9 rounded-full" />
                    <div className="git-panel-skeleton h-3 flex-1 rounded" />
                  </div>
                ))}
              </div>
            ) : entries.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-2.5 text-center">
                <p className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.stashListEmpty')}</p>
                <button
                  type="button"
                  className="quiet-control inline-flex h-7 items-center gap-1 rounded-full border-0 px-2.5 text-[10.5px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                  disabled={busy || saving}
                  onClick={openSave}
                >
                  <PackagePlus className="h-3 w-3" />
                  {t('detail.stashListSave')}
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {entries.map((entry) => {
                  const selected = selectedEntry?.ref === entry.ref
                  const rowPending = pending?.index === entry.index
                  return (
                    <button key={entry.ref} type="button" className={`w-full rounded-[12px] px-2 py-1.5 text-left transition-colors ${selected ? 'bg-[color:var(--color-primary)]/10' : 'hover:bg-[color:var(--color-accent)]/55'}`} onClick={() => setSelectedRef(entry.ref)} aria-pressed={selected}>
                      <div className="flex items-center gap-1.5">
                        <span className={`shrink-0 rounded-full px-1.5 py-px font-mono text-[9.5px] ${selected ? 'bg-[color:var(--color-primary)]/18 text-[color:var(--color-primary)]' : 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]'}`}>@{entry.index}</span>
                        <span className="min-w-0 flex-1 truncate text-[11.5px] text-[color:var(--color-foreground)]" title={entry.subject}>
                          {entry.subject || t('detail.stashListNoMessage')}
                        </span>
                        {rowPending && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[color:var(--color-warning)]" />}
                      </div>
                      {entry.date && <p className="mt-0.5 pl-[30px] text-[9.5px] text-[color:var(--color-muted-foreground)]/85">{formatStashDate(entry.date)}</p>}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex w-[92px] shrink-0 flex-col border-l border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/30">
          {actionButtons.map((action, index) => {
            const Icon = action.icon
            const running = pendingAction === action.key
            return (
              <button
                key={action.key}
                type="button"
                className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-1 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${index > 0 ? 'border-t border-[color:var(--color-border)]' : ''} ${
                  action.danger ? 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
                }`}
                disabled={actionsDisabled}
                onClick={() => {
                  if (!selectedEntry) return
                  if (action.key === 'apply') {
                    void runAction(selectedEntry, 'apply')
                    return
                  }
                  setConfirm({ entry: selectedEntry, action: action.key })
                }}
                title={actionTitle(action.hint)}
              >
                {running ? <Loader2 className={`h-3.5 w-3.5 animate-spin ${action.danger ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-warning)]'}`} /> : <Icon className="h-3.5 w-3.5" />}
                <span>{action.label}</span>
                <span className="text-[9px] leading-3 opacity-65">{action.note}</span>
              </button>
            )
          })}
        </div>
      </section>

      <ModalShell
        open={saveOpen}
        onClose={() => {
          if (!saving) setSaveOpen(false)
        }}
        widthClassName="max-w-[420px]"
        baseZIndex={STASH_MODAL_Z_INDEX}
        ariaLabel={t('detail.stashListSaveTitle')}
      >
        {saveOpen && (
          <>
            <div className="mb-3 flex items-start gap-2">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
                <PackagePlus className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="section-label mb-1">{t('detail.stashListTitle')}</p>
                <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('detail.stashListSaveTitle')}</p>
              </div>
            </div>
            <input
              type="text"
              value={saveMessage}
              maxLength={200}
              disabled={saving}
              onChange={(event) => setSaveMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void saveStash()
                }
              }}
              placeholder={t('detail.stashListSaveMessagePlaceholder')}
              className="quiet-control h-9 w-full rounded-full border-0 px-3.5 text-xs text-[color:var(--color-foreground)] placeholder:text-[color:var(--color-muted-foreground)] disabled:opacity-50"
              autoFocus
            />
            {saveError && <p className="mt-2 max-h-[72px] overflow-y-auto rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-3 py-2 text-[11px] leading-4 text-[color:var(--color-destructive)]">{saveError}</p>}
            <p className="mt-2 rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('detail.stashListSaveHint')}</p>
            <label className="mt-2 flex cursor-pointer items-center gap-2 px-1 text-[11px] text-[color:var(--color-foreground)]">
              <Checkbox className="h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={includeUntracked} disabled={saving} onChange={(event) => setIncludeUntracked(event.target.checked)} />
              {t('detail.stashListSaveIncludeUntracked')}
            </label>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={saving}
                onClick={() => setSaveOpen(false)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
                disabled={saving}
                onClick={() => {
                  void saveStash()
                }}
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('detail.stashListSave')}
              </button>
            </div>
          </>
        )}
      </ModalShell>

      <ModalShell
        open={confirm !== null}
        onClose={() => {
          if (!confirmRunning) setConfirm(null)
        }}
        widthClassName="max-w-[400px]"
        baseZIndex={STASH_MODAL_Z_INDEX}
        ariaLabel={confirm?.action === 'drop' ? t('detail.stashListConfirmDropTitle') : t('detail.stashListConfirmPopTitle')}
      >
        {confirm && (
          <>
            <div className="mb-3 flex items-start gap-2">
              <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${confirm.action === 'drop' ? 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)]' : 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]'}`}>
                {confirm.action === 'drop' ? <Trash2 className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              </span>
              <div className="min-w-0">
                <p className="section-label mb-1">{confirm.entry.ref}</p>
                <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{confirm.action === 'drop' ? t('detail.stashListConfirmDropTitle') : t('detail.stashListConfirmPopTitle')}</p>
              </div>
            </div>
            <p className="rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 px-3 py-2 text-[11.5px] leading-relaxed text-[color:var(--color-muted-foreground)]">
              {t(confirm.action === 'drop' ? 'detail.stashListConfirmDropMessage' : 'detail.stashListConfirmPopMessage', { ref: confirm.entry.ref })}
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={confirmRunning}
                onClick={() => setConfirm(null)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-xs font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${confirm.action === 'drop' ? 'bg-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive)]/85' : 'bg-primary hover:bg-primary-hover'}`}
                disabled={confirmRunning}
                onClick={() => {
                  if (confirm) void runAction(confirm.entry, confirm.action)
                }}
              >
                {confirmRunning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {confirm.action === 'drop' ? t('detail.stashListDrop') : t('detail.stashListPop')}
              </button>
            </div>
          </>
        )}
      </ModalShell>
    </>
  )
}
