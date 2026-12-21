import { Layers } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import type { WorkingSet } from './code.workingSets.model'
import { ManagedListDialog, type ManagedListDescriptor } from './ManagedListDialog'

type WorkingSetsDialogProps = {
  open: boolean
  sets: WorkingSet[]
  onSave: (sets: WorkingSet[]) => void
  onClose: () => void
}

type Draft = WorkingSet

export function WorkingSetsDialog({ open, sets, onSave, onClose }: WorkingSetsDialogProps) {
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

  const handleRemove = useCallback((id: string) => {
    setDrafts((prev) => prev.filter((item) => item.id !== id))
    setEditingId((prev) => (prev === id ? null : prev))
  }, [])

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
    renderIcon: () => <Layers className="h-3.5 w-3.5" />,
    renderSubtitle: (set) => t('codeWorkspace.workingSetPathCount', { count: set.paths.length }),
    renderEditor: (set, cancelButton) => (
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
    ),
  }

  return <ManagedListDialog open={open} items={drafts} baseline={sets} descriptor={descriptor} issues={issues} editingId={editingId} onEditingIdChange={setEditingId} onReorder={(next) => setDrafts(next)} onRemove={handleRemove} onSave={handleSave} onClose={onClose} />
}
