import { ArrowDown, ArrowUp, CheckCircle2, FolderOpen, ListEnd, ListStart, Pencil, Plus, Trash2, TriangleAlert, X, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectQuickFolder, ProjectQuickFolderTarget } from '../../../shared/types'
import { normalizeQuickFolderPath } from '../../../shared/projectQuickFolders'
import { ModalShell } from '../../components/ModalShell'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { toProjectRelativeDirectory } from '../../lib/projectPaths'

type ProjectQuickFoldersDialogProps = {
  open: boolean
  projectId: string
  projectPath: string
  folders: ProjectQuickFolder[]
  onSave: (projectId: string, folders: ProjectQuickFolder[]) => Promise<void>
  onClose: () => void
}

type Draft = {
  id: string
  name: string
  relativePath: string
  target: ProjectQuickFolderTarget
}

const TARGETS: ProjectQuickFolderTarget[] = ['first-child', 'last-child', 'file']

function targetLabelKey(target: ProjectQuickFolderTarget): string {
  if (target === 'first-child') return 'codeWorkspace.quickFolderTargetFirst'
  if (target === 'last-child') return 'codeWorkspace.quickFolderTargetLast'
  return 'codeWorkspace.quickFolderTargetFile'
}

function targetIcon(target: ProjectQuickFolderTarget) {
  if (target === 'first-child') return <ListStart className="h-3.5 w-3.5" />
  if (target === 'last-child') return <ListEnd className="h-3.5 w-3.5" />
  return <Zap className="h-3.5 w-3.5" />
}

function createDraftId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? `quick-${crypto.randomUUID()}` : `quick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function emptyDraft(): Draft {
  return { id: createDraftId(), name: '', relativePath: '', target: 'first-child' }
}

function describeTarget(t: ReturnType<typeof useI18n>['t'], draft: Draft): string {
  const path = draft.relativePath || '—'
  if (draft.target === 'first-child') return t('codeWorkspace.quickFolderLocateFirst', { path })
  if (draft.target === 'last-child') return t('codeWorkspace.quickFolderLocateLast', { path })
  return t('codeWorkspace.quickFolderLocateFile', { path })
}

export function ProjectQuickFoldersDialog({ open, projectId, projectPath, folders, onSave, onClose }: ProjectQuickFoldersDialogProps) {
  const { t } = useI18n()
  const [drafts, setDrafts] = useState<Draft[]>(() => folders.map((folder) => ({ ...folder })))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedCount, setSavedCount] = useState<number | null>(null)
  // 只在弹窗刚打开时载入 store 数据。保存成功后 folders prop 会更新，
  // 此时若重置 drafts/savedCount，刚出现的「已保存 N 条」横幅会立刻消失。
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDrafts(folders.map((folder) => ({ ...folder })))
      setEditingId(null)
      setSaveError(null)
      setSavedCount(null)
    }
    wasOpenRef.current = open
  }, [folders, open])

  const editing = useMemo(() => drafts.find((item) => item.id === editingId) ?? null, [drafts, editingId])
  const invalidPath = useMemo(() => Boolean(editing && !normalizeQuickFolderPath(editing.relativePath)), [editing])

  // 每条的校验错误：保存前先过一遍，避免「填了却没保存上」而用户毫不知情。
  const issues = useMemo(() => {
    const found = new Map<string, string>()
    const seen = new Set<string>()
    for (const [index, draft] of drafts.entries()) {
      const no = index + 1
      if (!draft.name.trim()) {
        found.set(draft.id, t('codeWorkspace.quickFolderIssueName', { no }))
        continue
      }
      if (!draft.relativePath.trim()) {
        found.set(draft.id, t('codeWorkspace.quickFolderIssuePathEmpty', { no }))
        continue
      }
      const normalized = normalizeQuickFolderPath(draft.relativePath)
      if (!normalized) {
        found.set(draft.id, t('codeWorkspace.quickFolderIssuePathInvalid', { no }))
        continue
      }
      if (seen.has(normalized)) {
        found.set(draft.id, t('codeWorkspace.quickFolderIssueDuplicate', { no }))
        continue
      }
      seen.add(normalized)
    }
    return found
  }, [drafts, t])

  const markDirty = useCallback(() => {
    setSavedCount(null)
    setSaveError(null)
  }, [])

  const updateEditing = useCallback(
    (patch: Partial<Draft>) => {
      if (!editingId) return
      markDirty()
      setDrafts((prev) => prev.map((item) => (item.id === editingId ? { ...item, ...patch } : item)))
    },
    [editingId, markDirty],
  )

  const handleAdd = useCallback(() => {
    const draft = emptyDraft()
    markDirty()
    setDrafts((prev) => [...prev, draft])
    setEditingId(draft.id)
  }, [markDirty])

  const handlePickDirectory = useCallback(async () => {
    if (!editing) return
    const selected = await window.electronAPI.selectDirectory(projectPath)
    if (!selected) return
    const relative = toProjectRelativeDirectory(projectPath, selected)
    if (!relative || normalizeQuickFolderPath(relative) !== relative) {
      toast.error(t('codeWorkspace.quickFolderOutsideProject'))
      return
    }
    updateEditing({ relativePath: relative, target: editing.target === 'file' ? 'first-child' : editing.target })
  }, [editing, projectPath, t, updateEditing])

  const handleRemove = useCallback(
    (id: string) => {
      markDirty()
      setDrafts((prev) => prev.filter((item) => item.id !== id))
      setEditingId((prev) => (prev === id ? null : prev))
    },
    [markDirty],
  )

  const handleMove = useCallback(
    (id: string, direction: -1 | 1) => {
      markDirty()
      setDrafts((prev) => {
        const index = prev.findIndex((item) => item.id === id)
        const nextIndex = index + direction
        if (index < 0 || nextIndex < 0 || nextIndex >= prev.length) return prev
        const next = [...prev]
        ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
        return next
      })
    },
    [markDirty],
  )

  const handleSave = useCallback(async () => {
    if (busy) return
    if (issues.size > 0) {
      setSaveError(t('codeWorkspace.quickFolderFixIssues', { count: issues.size }))
      return
    }
    setSaveError(null)
    const normalized = drafts.map((draft) => ({
      id: draft.id,
      name: draft.name.trim(),
      relativePath: normalizeQuickFolderPath(draft.relativePath) ?? '',
      target: draft.target,
    }))
    setBusy(true)
    try {
      await onSave(projectId, normalized)
      setSavedCount(normalized.length)
      toast.success(t('codeWorkspace.quickFoldersSaved', { count: normalized.length }))
    } catch {
      setSaveError(t('codeWorkspace.quickFoldersSaveFailed'))
    } finally {
      setBusy(false)
    }
  }, [busy, drafts, issues, onSave, projectId, t])

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[560px]" ariaLabel={t('codeWorkspace.quickFoldersDialogTitle')}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="section-label mb-1">{t('codeWorkspace.sectionWorkspace')}</p>
          <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('codeWorkspace.quickFoldersDialogTitle')}</p>
          <p className="mt-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.quickFoldersDialogDesc')}</p>
        </div>
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onClose} title={t('common.close')}>
          <X className="h-4 w-4" />
        </button>
      </div>

      {savedCount !== null && (
        <div className="mb-2 flex items-center gap-2 rounded-[13px] border border-[color:var(--color-success)]/40 bg-[color:var(--color-success-background)] px-3 py-2 text-[12px] text-[color:var(--color-success)]" role="status">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{t('codeWorkspace.quickFoldersSavedBanner', { count: savedCount })}</span>
        </div>
      )}
      {saveError !== null && (
        <div className="mb-2 flex items-center gap-2 rounded-[13px] border border-[color:var(--color-destructive)]/40 bg-[color:var(--color-destructive-background)] px-3 py-2 text-[12px] text-[color:var(--color-destructive)]" role="alert">
          <TriangleAlert className="h-4 w-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      <div className="grid max-h-[360px] min-w-0 grid-cols-1 gap-1.5 overflow-x-hidden overflow-y-auto px-0.5" style={{ overscrollBehavior: 'contain' }}>
        {drafts.length === 0 ? (
          <p className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 px-3 py-4 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.quickFoldersDialogEmpty')}</p>
        ) : (
          drafts.map((draft, index) => {
            const issue = issues.get(draft.id)
            return (
              <div
                key={draft.id}
                className={`min-w-0 rounded-[14px] border px-3 py-2 transition-colors ${issue ? 'border-[color:var(--color-destructive)]/50 bg-[color:var(--color-destructive-background)]/40' : editingId === draft.id ? 'border-[color:var(--color-primary)]/40 bg-[color:var(--color-primary)]/8' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/40'}`}
              >
                {editingId === draft.id ? (
                  <div className="grid gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        className="quiet-control min-w-0 flex-1 rounded-[11px] border border-[color:var(--color-border)] bg-transparent px-2.5 py-1.5 text-[12px] text-[color:var(--color-foreground)] outline-none"
                        value={draft.name}
                        placeholder={t('codeWorkspace.quickFolderNamePlaceholder')}
                        onChange={(event) => updateEditing({ name: event.target.value })}
                      />
                      <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => setEditingId(null)} title={t('common.cancel')}>
                        <ArrowUp className="h-3.5 w-3.5 rotate-45" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        className="quiet-control min-w-0 flex-1 rounded-[11px] border border-[color:var(--color-border)] bg-transparent px-2.5 py-1.5 text-[12px] text-[color:var(--color-foreground)] outline-none"
                        value={draft.relativePath}
                        placeholder={t('codeWorkspace.quickFolderPathPlaceholder')}
                        onChange={(event) => updateEditing({ relativePath: event.target.value })}
                      />
                      <button
                        type="button"
                        className="inline-flex h-8 items-center gap-1 rounded-[10px] border border-[color:var(--color-border)] px-2 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                        onClick={() => {
                          void handlePickDirectory()
                        }}
                        disabled={draft.target === 'file'}
                        title={t('codeWorkspace.quickFolderPickDirectory')}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {t('codeWorkspace.quickFolderPickDirectory')}
                      </button>
                    </div>
                    {invalidPath ? <p className="text-[10.5px] text-[color:var(--color-destructive)]">{t('codeWorkspace.quickFolderPathInvalid')}</p> : null}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {TARGETS.map((target) => (
                        <button
                          type="button"
                          key={target}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${draft.target === target ? 'border-[color:var(--color-primary)]/40 bg-[color:var(--color-primary)]/12 text-primary' : 'border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                          onClick={() => updateEditing({ target })}
                        >
                          {targetIcon(target)}
                          {t(targetLabelKey(target))}
                        </button>
                      ))}
                    </div>
                    <p className="rounded-[10px] bg-[color:var(--color-accent)]/50 px-2 py-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">{describeTarget(t, draft)}</p>
                  </div>
                ) : (
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 text-[color:var(--color-muted-foreground)]">{targetIcon(draft.target)}</span>
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditingId(draft.id)}>
                      <span className="block truncate text-[12px] text-[color:var(--color-foreground)]">{draft.name || t('codeWorkspace.quickFolderNamePlaceholder')}</span>
                      <span className="code-quick-card-path block truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">{describeTarget(t, draft)}</span>
                      {issue ? <span className="mt-0.5 block text-[10.5px] text-[color:var(--color-destructive)]">{issue}</span> : null}
                    </button>
                    <span className="shrink-0 rounded-full border border-[color:var(--color-border)] px-2 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t(targetLabelKey(draft.target))}</span>
                    <div className="flex shrink-0 items-center">
                      <button
                        type="button"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
                        onClick={() => handleMove(draft.id, -1)}
                        disabled={index === 0}
                        title={t('codeWorkspace.quickFolderMoveUp')}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
                        onClick={() => handleMove(draft.id, 1)}
                        disabled={index === drafts.length - 1}
                        title={t('codeWorkspace.quickFolderMoveDown')}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => setEditingId(draft.id)} title={t('codeWorkspace.quickFolderEdit')}>
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)]"
                        onClick={() => handleRemove(draft.id)}
                        title={t('codeWorkspace.quickFolderDelete')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <button type="button" className="quiet-control inline-flex h-9 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={handleAdd}>
          <Plus className="h-3.5 w-3.5" />
          {t('codeWorkspace.quickFolderAdd')}
        </button>
        <div className="flex items-center gap-2">
          <button type="button" className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="inline-flex h-9 min-w-[76px] items-center justify-center rounded-full bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
            onClick={() => {
              if (savedCount !== null) onClose()
              else void handleSave()
            }}
            disabled={busy}
          >
            {busy ? t('codeWorkspace.quickFoldersSaving') : savedCount !== null ? t('common.close') : t('common.save')}
          </button>
        </div>
      </div>
      <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.quickFolderSummary', { count: drafts.length })}</p>
    </ModalShell>
  )
}
