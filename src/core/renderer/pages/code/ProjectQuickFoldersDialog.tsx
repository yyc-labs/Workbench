import { FolderOpen, ListEnd, ListStart, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { normalizeQuickFolderPath } from '../../../shared/projectQuickFolders'
import type { ProjectFileNode, ProjectQuickFolder, ProjectQuickFolderTarget } from '../../../shared/types'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { toProjectRelativeDirectory } from '../../lib/projectPaths'
import { type ManagedListDescriptor, ManagedListDialog } from './ManagedListDialog'

type ProjectQuickFoldersDialogProps = {
  open: boolean
  projectId: string
  projectPath: string
  folders: ProjectQuickFolder[]
  /** 完整项目树快照（未受工作集裁剪），作为管理弹窗左侧拖拽源。 */
  treeNodes: readonly ProjectFileNode[]
  extraPaths?: readonly string[] | ReadonlySet<string>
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

export function ProjectQuickFoldersDialog({ open, projectId, projectPath, folders, treeNodes, extraPaths, onSave, onClose }: ProjectQuickFoldersDialogProps) {
  const { t } = useI18n()
  const [drafts, setDrafts] = useState<Draft[]>(() => folders.map((folder) => ({ ...folder })))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 只在弹窗刚打开时载入 store 数据，避免保存后 folders prop 更新覆盖用户在弹窗内的继续编辑。
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDrafts(folders.map((folder) => ({ ...folder })))
      setEditingId(null)
    }
    wasOpenRef.current = open
  }, [folders, open])

  const editing = useMemo(() => drafts.find((item) => item.id === editingId) ?? null, [drafts, editingId])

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

  const updateEditing = useCallback(
    (patch: Partial<Draft>) => {
      if (!editingId) return
      setDrafts((prev) => prev.map((item) => (item.id === editingId ? { ...item, ...patch } : item)))
    },
    [editingId],
  )

  const handleAdd = useCallback(() => {
    const draft = emptyDraft()
    setDrafts((prev) => [...prev, draft])
    setEditingId(draft.id)
  }, [])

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

  const handleRemove = useCallback((id: string) => {
    setDrafts((prev) => prev.filter((item) => item.id !== id))
    setEditingId((prev) => (prev === id ? null : prev))
  }, [])

  // 左侧树拖来的路径设为该行目标：快捷目录每行只有单个路径，故语义为「并入目标行」。
  const handleDropPathsOnItem = useCallback(
    (draft: Draft, paths: string[]) => {
      const path = normalizeQuickFolderPath(paths[0] ?? '')
      if (!path) {
        toast.error(t('codeWorkspace.quickFolderPathInvalid'))
        return
      }
      if (drafts.some((item) => item.id !== draft.id && normalizeQuickFolderPath(item.relativePath) === path)) {
        toast.error(t('codeWorkspace.quickFolderPathDuplicate'))
        return
      }
      const name = draft.name.trim() || path.split('/').pop() || path
      setDrafts((prev) => prev.map((item) => (item.id === draft.id ? { ...item, relativePath: path, name } : item)))
      toast.success(t('codeWorkspace.quickFolderPathSet', { path }))
    },
    [drafts, t],
  )

  const handleSave = useCallback(async () => {
    if (busy) return
    if (issues.size > 0) {
      toast.error(t('codeWorkspace.quickFolderFixIssues', { count: issues.size }))
      return
    }
    const normalized = drafts.map((draft) => ({
      id: draft.id,
      name: draft.name.trim(),
      relativePath: normalizeQuickFolderPath(draft.relativePath) ?? '',
      target: draft.target,
    }))
    setBusy(true)
    let saved = false
    try {
      await onSave(projectId, normalized)
      saved = true
      toast.success(t('codeWorkspace.quickFoldersSaved', { count: normalized.length }))
    } catch {
      toast.error(t('codeWorkspace.quickFoldersSaveFailed'))
    } finally {
      setBusy(false)
    }
    if (saved) onClose()
  }, [busy, drafts, issues, onClose, onSave, projectId, t])

  const descriptor: ManagedListDescriptor<Draft> = {
    title: t('codeWorkspace.quickFoldersDialogTitle'),
    description: t('codeWorkspace.quickFoldersDialogDesc'),
    placeholder: t('codeWorkspace.quickFolderNamePlaceholder'),
    emptyText: t('codeWorkspace.quickFoldersDialogEmpty'),
    renameLabel: t('codeWorkspace.quickFolderEdit'),
    deleteLabel: t('codeWorkspace.quickFolderDelete'),
    dragLabel: t('codeWorkspace.quickFolderDragToReorder'),
    cancelLabel: t('common.cancel'),
    saveLabel: t('common.save'),
    savingLabel: t('codeWorkspace.quickFoldersSaving'),
    saveDisabledHint: t('codeWorkspace.noChangesToSave'),
    addLabel: t('codeWorkspace.quickFolderAdd'),
    summary: t('codeWorkspace.quickFolderSummary', { count: drafts.length }),
    summaryAtBottom: true,
    treePane: {
      title: t('codeWorkspace.managedTreePaneTitle'),
      searchPlaceholder: t('codeWorkspace.managedTreeSearchPlaceholder'),
      hint: t('codeWorkspace.managedTreePaneHint'),
      nodes: treeNodes,
      extraPaths,
      projectPath,
    },
    onDropPathsOnItem: handleDropPathsOnItem,
    widthClassName: 'max-w-[960px]',
    renderIcon: (draft) => targetIcon(draft.target),
    renderSubtitle: (draft) => describeTarget(t, draft),
    renderBadge: (draft) => <span className="shrink-0 rounded-full border border-[color:var(--color-border)] px-2 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t(targetLabelKey(draft.target))}</span>,
    renderEditor: (draft, cancelButton) => {
      const invalid = !normalizeQuickFolderPath(draft.relativePath)
      return (
        <div className="grid gap-2">
          <div className="flex items-center gap-2">
            <input
              className="quiet-control min-w-0 flex-1 rounded-[11px] border border-[color:var(--color-border)] bg-transparent px-2.5 py-1.5 text-[12px] text-[color:var(--color-foreground)] outline-none"
              value={draft.name}
              placeholder={t('codeWorkspace.quickFolderNamePlaceholder')}
              onChange={(event) => updateEditing({ name: event.target.value })}
            />
            {cancelButton}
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
          {invalid ? <p className="text-[10.5px] text-[color:var(--color-destructive)]">{t('codeWorkspace.quickFolderPathInvalid')}</p> : null}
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
      )
    },
  }

  return (
    <ManagedListDialog
      open={open}
      items={drafts}
      baseline={folders}
      descriptor={descriptor}
      issues={issues}
      editingId={editingId}
      saving={busy}
      onEditingIdChange={setEditingId}
      onReorder={(next) => setDrafts(next)}
      onRemove={handleRemove}
      onSave={() => {
        void handleSave()
      }}
      onClose={onClose}
      onAdd={handleAdd}
    />
  )
}
