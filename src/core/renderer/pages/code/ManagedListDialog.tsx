import { DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, Pencil, Plus, Trash2, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useCallback, useMemo, useRef } from 'react'
import { ModalShell } from '../../components/ModalShell'
import { SORTABLE_REORDER_TRANSITION, useFlipReorder } from '../../hooks/useFlipReorder'
import { useI18n } from '../../i18n'
import { createListBoundsModifier, pointerFirstCollision } from '../../lib/dndSorting'

/** 列表管理弹窗的最小实体约束：有稳定 id 与显示名即可接入。 */
type ManagedItem = { id: string; name: string }

/**
 * 列表管理弹窗的声明式描述：文案、行渲染规则集中一处，新增同类实体只需再登记一份 descriptor。
 * 引擎（ManagedListDialog）只认 descriptor，不认识具体业务实体。
 */
export type ManagedListDescriptor<T extends ManagedItem> = {
  title: string
  description: string
  placeholder: string
  emptyText: string
  renameLabel: string
  deleteLabel: string
  dragLabel: string
  cancelLabel: string
  saveLabel: string
  savingLabel: string
  /** 无改动时保存按钮的置灰提示。 */
  saveDisabledHint?: string
  addLabel?: string
  summary: string
  /** 摘要位置：快捷目录底部、工作集左侧。 */
  summaryAtBottom?: boolean
  renderIcon: (item: T) => ReactNode
  renderSubtitle: (item: T) => ReactNode
  renderBadge?: (item: T) => ReactNode
  /** 编辑态内容；cancelButton 由引擎统一生成，调用方决定放置位置。 */
  renderEditor: (item: T, cancelButton: ReactNode) => ReactNode
}

type ManagedListDialogProps<T extends ManagedItem> = {
  open: boolean
  items: T[]
  /** 弹窗打开时的初始数据（来自 store/props），用于判断是否有改动。 */
  baseline: T[]
  descriptor: ManagedListDescriptor<T>
  issues: Map<string, string>
  editingId: string | null
  saving?: boolean
  onEditingIdChange: (id: string | null) => void
  onReorder: (items: T[]) => void
  onRemove: (id: string) => void
  onSave: () => void
  onClose: () => void
  onAdd?: () => void
}

type ManagedRowProps<T extends ManagedItem> = {
  item: T
  descriptor: ManagedListDescriptor<T>
  issue?: string
  editing: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onRemove: () => void
}

/** 单行：整行内容区即拖拽把手（编辑态禁用），编辑/删除按钮独立于把手之外。 */
function ManagedRow<T extends ManagedItem>({ item, descriptor, issue, editing, onStartEdit, onCancelEdit, onRemove }: ManagedRowProps<T>) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: editing,
    transition: SORTABLE_REORDER_TRANSITION,
  })
  const style = { transform: CSS.Translate.toString(transform), transition }
  const cancelButton = (
    <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onCancelEdit} title={descriptor.cancelLabel}>
      <X className="h-3.5 w-3.5" />
    </button>
  )

  return (
    <div
      ref={setNodeRef}
      data-flip-id={item.id}
      style={style}
      className={`min-w-0 rounded-[14px] border px-3 py-2 transition-colors ${issue ? 'border-[color:var(--color-destructive)]/50 bg-[color:var(--color-destructive-background)]/40' : editing ? 'border-[color:var(--color-primary)]/40 bg-[color:var(--color-primary)]/8' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/40'} ${isDragging ? 'opacity-50 will-change-transform' : ''}`}
    >
      {editing ? (
        descriptor.renderEditor(item, cancelButton)
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          <div ref={setActivatorNodeRef} className="flex min-w-0 flex-1 cursor-grab items-center gap-2 touch-none active:cursor-grabbing" title={descriptor.dragLabel} {...attributes} {...listeners}>
            <span className="shrink-0 text-[color:var(--color-muted-foreground)]">{descriptor.renderIcon(item)}</span>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={onStartEdit}>
              <span className="block truncate text-[12px] text-[color:var(--color-foreground)]">{item.name || descriptor.placeholder}</span>
              <span className="block truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">{descriptor.renderSubtitle(item)}</span>
              {issue ? <span className="mt-0.5 block text-[10.5px] text-[color:var(--color-destructive)]">{issue}</span> : null}
            </button>
            {descriptor.renderBadge ? descriptor.renderBadge(item) : null}
            <GripVertical className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] opacity-60" />
          </div>
          <div className="flex shrink-0 items-center">
            <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onStartEdit} title={descriptor.renameLabel}>
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)]" onClick={onRemove} title={descriptor.deleteLabel}>
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * 列表管理弹窗引擎：负责 ModalShell 装配、拖拽排序（dnd-kit + FLIP）、底部按钮。
 * 业务差异全部走 descriptor，不在此处堆实体专属分支。
 */
export function ManagedListDialog<T extends ManagedItem>({ open, items, baseline, descriptor, issues, editingId, saving, onEditingIdChange, onReorder, onRemove, onSave, onClose, onAdd }: ManagedListDialogProps<T>) {
  const { t } = useI18n()
  // 渲染期间记录「打开瞬间」的初始快照：baseline 来自父组件的 store 数据，
  // 不能拿 items（父组件在 open 时序里才 setDrafts，第一帧可能是上一轮的旧值）。
  const snapshotRef = useRef<string | null>(null)
  const prevOpenRef = useRef(false)
  if (open) {
    if (!prevOpenRef.current) snapshotRef.current = JSON.stringify(baseline)
  } else {
    snapshotRef.current = null
  }
  prevOpenRef.current = open
  const isDirty = open && snapshotRef.current !== null && JSON.stringify(items) !== snapshotRef.current
  const dragSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  )
  const listRef = useRef<HTMLDivElement | null>(null)
  const { captureFirst, cancelFlip } = useFlipReorder(listRef, items)
  const listBounds = useMemo(() => createListBoundsModifier(listRef), [listRef])

  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over || active.id === over.id) return
      const oldIndex = items.findIndex((item) => item.id === active.id)
      const newIndex = items.findIndex((item) => item.id === over.id)
      if (oldIndex < 0 || newIndex < 0) return
      // 先捕获 First（DOM 仍带拖拽 transform），再更新顺序触发 FLIP 补间。
      captureFirst()
      onReorder(arrayMove(items, oldIndex, newIndex))
    },
    [captureFirst, items, onReorder],
  )

  const summaryNode = <span className="text-[10.5px] text-[color:var(--color-muted-foreground)]">{descriptor.summary}</span>

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[560px]" ariaLabel={descriptor.title}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="section-label mb-1">{t('codeWorkspace.sectionWorkspace')}</p>
          <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{descriptor.title}</p>
          <p className="mt-1 text-[11px] text-[color:var(--color-muted-foreground)]">{descriptor.description}</p>
        </div>
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onClose} title={t('common.close')}>
          <X className="h-4 w-4" />
        </button>
      </div>

      <DndContext sensors={dragSensors} collisionDetection={pointerFirstCollision} modifiers={[listBounds]} onDragStart={cancelFlip} onDragEnd={handleDragEnd}>
        <SortableContext items={items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
          <div ref={listRef} className="grid max-h-[360px] min-w-0 grid-cols-1 gap-1.5 overflow-x-hidden overflow-y-auto px-0.5" style={{ overscrollBehavior: 'contain' }}>
            {items.length === 0 ? (
              <p className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 px-3 py-4 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{descriptor.emptyText}</p>
            ) : (
              items.map((item) => <ManagedRow key={item.id} item={item} descriptor={descriptor} issue={issues.get(item.id)} editing={editingId === item.id} onStartEdit={() => onEditingIdChange(item.id)} onCancelEdit={() => onEditingIdChange(null)} onRemove={() => onRemove(item.id)} />)
            )}
          </div>
        </SortableContext>
      </DndContext>

      <div className="mt-3 flex items-center justify-between gap-2">
        {descriptor.addLabel && onAdd ? (
          <button type="button" className="quiet-control inline-flex h-9 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onAdd}>
            <Plus className="h-3.5 w-3.5" />
            {descriptor.addLabel}
          </button>
        ) : descriptor.summaryAtBottom ? (
          <span />
        ) : (
          summaryNode
        )}
        <div className="flex items-center gap-2">
          <button type="button" className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="inline-flex h-9 min-w-[76px] items-center justify-center rounded-full bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
            onClick={onSave}
            disabled={saving || !isDirty}
            title={!isDirty ? descriptor.saveDisabledHint : undefined}
          >
            {saving ? descriptor.savingLabel : descriptor.saveLabel}
          </button>
        </div>
      </div>
      {descriptor.summaryAtBottom ? <div className="mt-2">{summaryNode}</div> : null}
    </ModalShell>
  )
}
