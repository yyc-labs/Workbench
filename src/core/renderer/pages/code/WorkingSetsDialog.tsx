import { Folder, Layers, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileNode } from '../../../shared/types'
import { FileIcon } from '../../components/FileIcon'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import type { WorkingSet } from './code.workingSets.model'
import { normalizeDroppedPaths } from './code.workspaceRailModel'
import { type ManagedListDescriptor, ManagedListDialog } from './ManagedListDialog'

type WorkingSetsDialogProps = {
  open: boolean
  sets: WorkingSet[]
  /** 完整项目树快照（未受工作集裁剪），作为管理弹窗左侧拖拽源。 */
  treeNodes: readonly ProjectFileNode[]
  extraPaths?: readonly string[] | ReadonlySet<string>
  projectPath: string
  onSave: (sets: WorkingSet[]) => void
  onClose: () => void
}

type Draft = WorkingSet

type ManagedPathRowProps = {
  path: string
  onRemove?: () => void
  removeDisabled?: boolean
  removeTitle?: string
}

/** 与左侧文件树同款行：chevron 占位 + 目录/文件图标 + 路径文本，编辑态额外带删除按钮。 */
function ManagedPathRow({ path, onRemove, removeDisabled, removeTitle }: ManagedPathRowProps) {
  const isDirectory = path.endsWith('/')
  const cleanPath = isDirectory ? path.slice(0, -1) : path
  return (
    <div className="code-tree-row" style={{ paddingLeft: 10 }}>
      <span className="inline-block h-3.5 w-3.5 shrink-0" />
      {isDirectory ? <Folder className="h-4 w-4 shrink-0 text-[color:var(--color-warning)]" /> : <FileIcon path={cleanPath} className="h-[18px] w-[18px] shrink-0" />}
      <span className="block min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)]" title={path}>
        {cleanPath}
      </span>
      {onRemove ? (
        <button
          type="button"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)] disabled:cursor-not-allowed disabled:opacity-40"
          onClick={onRemove}
          disabled={removeDisabled}
          title={removeTitle}
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  )
}

export function WorkingSetsDialog({ open, sets, treeNodes, extraPaths, projectPath, onSave, onClose }: WorkingSetsDialogProps) {
  const { t } = useI18n()
  const [drafts, setDrafts] = useState<Draft[]>(() => sets.map((set) => ({ ...set, paths: [...set.paths] })))
  const [editingId, setEditingId] = useState<string | null>(null)
  // 只在弹窗刚打开时载入 props，保存成功后 sets 更新不应重置用户在弹窗内的继续编辑。
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDrafts(sets.map((set) => ({ ...set, paths: [...set.paths] })))
      setEditingId(null)
    }
    wasOpenRef.current = open
  }, [sets, open])

  const issues = useMemo(() => {
    const found = new Map<string, string>()
    const seen = new Set<string>()
    for (const [index, draft] of drafts.entries()) {
      const no = index + 1
      if (!draft.name.trim()) {
        found.set(draft.id, t('codeWorkspace.workingSetIssueName', { no }))
        continue
      }
      if (seen.has(draft.name.trim())) {
        found.set(draft.id, t('codeWorkspace.workingSetIssueDuplicate', { no }))
        continue
      }
      seen.add(draft.name.trim())
    }
    return found
  }, [drafts, t])

  const updateEditing = useCallback(
    (name: string) => {
      if (!editingId) return
      setDrafts((prev) => prev.map((item) => (item.id === editingId ? { ...item, name } : item)))
    },
    [editingId],
  )

  // 编辑态逐条移除路径；至少保留一项，避免保存时被归一化丢弃整个工作集。
  const removeEditingPath = useCallback(
    (path: string) => {
      if (!editingId) return
      setDrafts((prev) => prev.map((item) => (item.id === editingId ? { ...item, paths: item.paths.filter((candidate) => candidate !== path) } : item)))
    },
    [editingId],
  )

  const handleRemove = useCallback((id: string) => {
    setDrafts((prev) => prev.filter((item) => item.id !== id))
    setEditingId((prev) => (prev === id ? null : prev))
  }, [])

  // 左侧树拖来的路径并入该工作集草稿：按带尾斜杠口径去重，重复的跳过并提示。
  const handleDropPathsOnItem = useCallback(
    (draft: Draft, paths: string[]) => {
      const incoming = normalizeDroppedPaths(paths)
      const existing = new Set(draft.paths)
      const fresh = incoming.filter((path) => !existing.has(path))
      if (fresh.length === 0) {
        toast.info(t('codeWorkspace.workingSetPathsSkipped', { count: incoming.length }))
        return
      }
      setDrafts((prev) => prev.map((item) => (item.id === draft.id ? { ...item, paths: [...item.paths, ...fresh] } : item)))
      const skipped = incoming.length - fresh.length
      if (skipped > 0) toast.info(t('codeWorkspace.workingSetPathsSkipped', { count: skipped }))
    },
    [t],
  )

  const handleSave = useCallback(() => {
    if (issues.size > 0) {
      toast.error(t('codeWorkspace.workingSetFixIssues', { count: issues.size }))
      return
    }
    const normalized = drafts.map((draft) => ({ ...draft, name: draft.name.trim() }))
    onSave(normalized)
    toast.success(t('codeWorkspace.workingSetsSaved', { count: normalized.length }))
    onClose()
  }, [drafts, issues, onClose, onSave, t])

  const descriptor: ManagedListDescriptor<Draft> = {
    title: t('codeWorkspace.workingSetDialogTitle'),
    description: t('codeWorkspace.workingSetDialogDesc'),
    placeholder: t('codeWorkspace.workingSetNamePlaceholder'),
    emptyText: t('codeWorkspace.workingSetDialogEmpty'),
    renameLabel: t('codeWorkspace.workingSetRename'),
    deleteLabel: t('codeWorkspace.workingSetDelete'),
    dragLabel: t('codeWorkspace.workingSetDragToReorder'),
    cancelLabel: t('common.cancel'),
    saveLabel: t('common.save'),
    savingLabel: t('common.save'),
    saveDisabledHint: t('codeWorkspace.noChangesToSave'),
    summary: t('codeWorkspace.workingSetSummary', { count: drafts.length }),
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
    renderIcon: () => <Layers className="h-3.5 w-3.5" />,
    renderSubtitle: (set) => t('codeWorkspace.workingSetPathCount', { count: set.paths.length }),
    renderMeta: (set) => (
      <div className="mt-1 min-h-0 flex-1 overflow-y-auto">
        {set.paths.map((path) => (
          <ManagedPathRow key={path} path={path} />
        ))}
      </div>
    ),
    renderEditor: (set, cancelButton) => (
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-center gap-2">
          <input
            className="quiet-control min-w-0 flex-1 rounded-[11px] border border-[color:var(--color-border)] bg-transparent px-2.5 py-1.5 text-[12px] text-[color:var(--color-foreground)] outline-none"
            value={set.name}
            placeholder={t('codeWorkspace.workingSetNamePlaceholder')}
            onChange={(event) => updateEditing(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') setEditingId(null)
            }}
            autoFocus
          />
          {cancelButton}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto rounded-[11px] border border-[color:var(--color-border)] py-1">
          {set.paths.map((path) => {
            const onlyOne = set.paths.length <= 1
            return <ManagedPathRow key={path} path={path} onRemove={() => removeEditingPath(path)} removeDisabled={onlyOne} removeTitle={onlyOne ? t('codeWorkspace.workingSetKeepOnePath') : t('codeWorkspace.workingSetRemovePath')} />
          })}
        </div>
      </div>
    ),
  }

  return <ManagedListDialog open={open} items={drafts} baseline={sets} descriptor={descriptor} issues={issues} editingId={editingId} onEditingIdChange={setEditingId} onReorder={(next) => setDrafts(next)} onRemove={handleRemove} onSave={handleSave} onClose={onClose} />
}
