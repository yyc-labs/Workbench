import { closestCenter, DndContext, type DragEndEvent, type DraggableAttributes, type DraggableSyntheticListeners, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Check, FolderTree, GripVertical, Hash, Pin, PlayCircle, Tag } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectFolder, ProjectTag } from '../../shared/types'
import { PROJECT_ACCENT_KEYS } from '../../shared/types/project'
import { useI18n } from '../i18n'
import { useAppStore } from '../stores/appStore'
import { Tooltip } from './ui/tooltip'

export type ClassifierFilter = { type: 'all' } | { type: 'pinned' } | { type: 'running' } | { type: 'uncategorized' } | { type: 'folder'; folderId: string } | { type: 'tag'; tagId: string }

interface WorkspaceClassifierPanelProps {
  folders: ProjectFolder[]
  tags: ProjectTag[]
  activeFilter: ClassifierFilter
  counts: {
    all: number
    pinned: number
    running: number
    uncategorized: number
    byFolder: Record<string, number>
    byTag: Record<string, number>
  }
  onChangeFilter: (filter: ClassifierFilter) => void
  onReorderFolders: (activeFolderId: string, overFolderId: string) => Promise<void> | void
  onReorderTags: (activeTagId: string, overTagId: string) => Promise<void> | void
  startupDefaultFilter?: ClassifierFilter
  onSetStartupDefaultFilter: (filter?: ClassifierFilter) => Promise<void> | void
}

function isActiveFilter(active: ClassifierFilter, target: ClassifierFilter): boolean {
  if (active.type !== target.type) return false
  if (active.type === 'folder' && target.type === 'folder') return active.folderId === target.folderId
  if (active.type === 'tag' && target.type === 'tag') return active.tagId === target.tagId
  return true
}

/** 行首色点：点击弹出 portal 色板（挂 body，避免被侧栏滚动容器裁切）；再点当前色 = 恢复默认蓝。 */
function DotColorButton({ current, onPick }: { current: string; onPick: (color?: string) => void }) {
  const { t } = useI18n()
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const paletteRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!pos) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (paletteRef.current?.contains(target) || buttonRef.current?.contains(target)) return
      setPos(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [pos])

  return (
    <>
      <Tooltip content={t('projectMeta.colorPickHint')} side="right" disabled={Boolean(pos)}>
        <button
          ref={buttonRef}
          type="button"
          aria-label={t('projectMeta.colorLabel')}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:ring-2 hover:ring-[color:var(--color-border)]"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            if (pos) {
              setPos(null)
              return
            }
            const rect = buttonRef.current?.getBoundingClientRect()
            if (rect) setPos({ x: rect.left - 8, y: rect.bottom + 6 })
          }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: current }} />
        </button>
      </Tooltip>
      {pos &&
        createPortal(
          <div
            ref={paletteRef}
            className="fixed z-[9998] flex gap-1.5 rounded-[12px] border p-2"
            style={{ left: pos.x, top: pos.y, background: 'var(--color-popover)', borderColor: 'var(--color-border)', boxShadow: 'var(--shadow-popover)' }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {PROJECT_ACCENT_KEYS.map((key) => {
              const swatchColor = `var(--project-accent-${key})`
              const active = current === swatchColor
              return (
                <button
                  key={key}
                  type="button"
                  title={t(`projectMeta.colorNames.${key}`)}
                  aria-label={t(`projectMeta.colorNames.${key}`)}
                  className={`h-5 w-5 rounded-full transition-transform hover:scale-110 ${active ? 'ring-2 ring-offset-1' : ''}`}
                  style={
                    {
                      background: swatchColor,
                      '--tw-ring-color': swatchColor,
                      '--tw-ring-offset-color': 'var(--color-popover)',
                    } as React.CSSProperties
                  }
                  onClick={() => {
                    onPick(active ? undefined : swatchColor)
                    setPos(null)
                  }}
                />
              )
            })}
          </div>,
          document.body,
        )}
    </>
  )
}

function NavItem({
  icon,
  label,
  count,
  active,
  onClick,
  colorDot,
  onPickColor,
  dragAttributes,
  dragListeners,
  isDragging = false,
  onContextMenu,
}: {
  icon: React.ReactNode
  label: string
  count: number
  active: boolean
  onClick: () => void
  colorDot?: string
  onPickColor?: (color?: string) => void
  dragAttributes?: DraggableAttributes
  dragListeners?: DraggableSyntheticListeners
  isDragging?: boolean
  onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void
}) {
  const isDraggable = Boolean(dragListeners)

  return (
    <div
      role="button"
      tabIndex={0}
      className={`flex w-full items-center gap-2 rounded-[12px] px-2.5 py-2 text-left text-sm transition-colors ${
        active ? 'font-medium text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
      } ${isDraggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} ${isDragging ? 'opacity-75' : ''}`}
      style={active ? { background: 'color-mix(in srgb, var(--color-primary) 9%, transparent)' } : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
      onContextMenu={onContextMenu}
      {...dragAttributes}
      {...dragListeners}
    >
      {colorDot && (onPickColor ? <DotColorButton current={colorDot} onPick={onPickColor} /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: colorDot }} />)}
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className={`shrink-0 text-[11px] ${active ? 'text-[color:var(--color-primary)]/70' : 'text-[color:var(--color-muted-foreground)]'}`}>{count}</span>
      {isDraggable && <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-65" />}
    </div>
  )
}

interface SidebarDefaultContextMenuState {
  x: number
  y: number
  label: string
  filter: ClassifierFilter
}

function SidebarDefaultContextMenu({ x, y, label, isDefault, onSetDefault, onClearDefault, onClose }: { x: number; y: number; label: string; isDefault: boolean; onSetDefault: () => void | Promise<void>; onClearDefault: () => void | Promise<void>; onClose: () => void }) {
  const { t } = useI18n()
  const handleClick = useCallback(
    async (action: () => void | Promise<void>) => {
      await action()
      onClose()
    },
    [onClose],
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const timer = setTimeout(() => {
      const onDocClick = () => onClose()
      document.addEventListener('click', onDocClick)
      return () => document.removeEventListener('click', onDocClick)
    }, 0)
    return () => clearTimeout(timer)
  }, [onClose])

  const width = 248
  const adjustedX = Math.min(Math.max(8, x), window.innerWidth - width - 8)
  const adjustedY = Math.min(Math.max(8, y), window.innerHeight - 160)

  return createPortal(
    <div
      className="fixed z-[9998] min-w-[248px] rounded-[18px] p-2"
      style={{
        top: adjustedY,
        left: adjustedX,
        background: 'var(--color-popover)',
        border: '1px solid var(--color-border)',
        backdropFilter: 'saturate(165%) blur(22px)',
        WebkitBackdropFilter: 'saturate(165%) blur(22px)',
        boxShadow: 'var(--shadow-popover)',
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="px-3 py-2 text-xs text-[color:var(--color-muted-foreground)]">
        {t('common.sidebarItem')}: <span className="text-[color:var(--color-foreground)]">{label}</span>
      </div>
      <button
        className="group flex w-full items-center gap-2.5 rounded-[14px] px-3 py-2 text-left text-[13px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/70"
        onClick={() => {
          void handleClick(onSetDefault)
        }}
      >
        <Check className={`h-4 w-4 ${isDefault ? 'text-primary' : 'text-[color:var(--color-muted-foreground)]'}`} />
        <span className={isDefault ? 'text-primary font-medium' : ''}>{t('common.setAsDefaultStartupFilter')}</span>
      </button>
      {isDefault && (
        <button
          className="group mt-1 flex w-full items-center gap-2.5 rounded-[14px] px-3 py-2 text-left text-[13px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/70"
          onClick={() => {
            void handleClick(onClearDefault)
          }}
        >
          <span className="h-4 w-4" />
          <span>{t('common.clearDefaultSelection')}</span>
        </button>
      )}
    </div>,
    document.body,
  )
}

function SortableFolderNavItem({ folder, count, active, onClick, onContextMenu }: { folder: ProjectFolder; count: number; active: boolean; onClick: () => void; onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: folder.id,
  })
  const setFolderColor = useAppStore((s) => s.setFolderColor)
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  return (
    <div ref={setNodeRef} style={style}>
      <NavItem
        icon={<FolderTree className="h-4 w-4" />}
        label={folder.name}
        count={count}
        active={active}
        onClick={onClick}
        onContextMenu={onContextMenu}
        colorDot={folder.color || 'var(--color-primary)'}
        onPickColor={(color) => void setFolderColor(folder.id, color)}
        dragAttributes={attributes}
        dragListeners={listeners}
        isDragging={isDragging}
      />
    </div>
  )
}

function SortableTagNavItem({ tag, count, active, onClick, onContextMenu }: { tag: ProjectTag; count: number; active: boolean; onClick: () => void; onContextMenu?: (e: React.MouseEvent<HTMLElement>) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tag.id,
  })
  const setTagColor = useAppStore((s) => s.setTagColor)
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  return (
    <div ref={setNodeRef} style={style}>
      <NavItem
        icon={<Tag className="h-4 w-4" />}
        label={tag.name}
        count={count}
        active={active}
        onClick={onClick}
        onContextMenu={onContextMenu}
        colorDot={tag.color || 'var(--color-primary)'}
        onPickColor={(color) => void setTagColor(tag.id, color)}
        dragAttributes={attributes}
        dragListeners={listeners}
        isDragging={isDragging}
      />
    </div>
  )
}

export function WorkspaceClassifierPanel({ folders, tags, activeFilter, counts, onChangeFilter, onReorderFolders, onReorderTags, startupDefaultFilter, onSetStartupDefaultFilter }: WorkspaceClassifierPanelProps) {
  const [defaultContextMenu, setDefaultContextMenu] = useState<SidebarDefaultContextMenuState | null>(null)
  const { t } = useI18n()

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  )

  const handleFolderDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    void onReorderFolders(String(active.id), String(over.id))
  }

  const handleTagDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    void onReorderTags(String(active.id), String(over.id))
  }

  const openDefaultContextMenu = (label: string, filter: ClassifierFilter, e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDefaultContextMenu({
      x: e.clientX,
      y: e.clientY,
      label,
      filter,
    })
  }

  const isSameDefaultFilter = (target: ClassifierFilter): boolean => {
    if (!startupDefaultFilter || startupDefaultFilter.type !== target.type) return false
    if (target.type === 'folder' && startupDefaultFilter.type === 'folder') {
      return startupDefaultFilter.folderId === target.folderId
    }
    if (target.type === 'tag' && startupDefaultFilter.type === 'tag') {
      return startupDefaultFilter.tagId === target.tagId
    }
    return true
  }

  return (
    <aside className="w-full px-1 md:w-[260px] md:min-w-[260px]">
      <div className="mb-1.5 mt-1 px-2 text-[10px] font-medium uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('common.projectViews')}</div>

      <div className="space-y-1">
        <NavItem icon={<FolderTree className="h-4 w-4" />} label={t('common.allProjects')} count={counts.all} active={isActiveFilter(activeFilter, { type: 'all' })} onClick={() => onChangeFilter({ type: 'all' })} onContextMenu={(e) => openDefaultContextMenu(t('common.allProjects'), { type: 'all' }, e)} />
        <NavItem icon={<Pin className="h-4 w-4" />} label={t('common.pinned')} count={counts.pinned} active={isActiveFilter(activeFilter, { type: 'pinned' })} onClick={() => onChangeFilter({ type: 'pinned' })} onContextMenu={(e) => openDefaultContextMenu(t('common.pinned'), { type: 'pinned' }, e)} />
        <NavItem icon={<PlayCircle className="h-4 w-4" />} label={t('common.running')} count={counts.running} active={isActiveFilter(activeFilter, { type: 'running' })} onClick={() => onChangeFilter({ type: 'running' })} onContextMenu={(e) => openDefaultContextMenu(t('common.running'), { type: 'running' }, e)} />
        <NavItem
          icon={<Hash className="h-4 w-4" />}
          label={t('common.uncategorized')}
          count={counts.uncategorized}
          active={isActiveFilter(activeFilter, { type: 'uncategorized' })}
          onClick={() => onChangeFilter({ type: 'uncategorized' })}
          onContextMenu={(e) => openDefaultContextMenu(t('common.uncategorized'), { type: 'uncategorized' }, e)}
        />
      </div>

      <div className="mt-4">
        <div className="mb-1.5 px-2 text-[10px] font-medium uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('common.folders')}</div>
        <div className="space-y-1">
          {folders.length > 0 ? (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleFolderDragEnd}>
              <SortableContext items={folders.map((folder) => folder.id)} strategy={verticalListSortingStrategy}>
                {folders.map((folder) => (
                  <SortableFolderNavItem
                    key={folder.id}
                    folder={folder}
                    count={counts.byFolder[folder.id] ?? 0}
                    active={isActiveFilter(activeFilter, { type: 'folder', folderId: folder.id })}
                    onClick={() => onChangeFilter({ type: 'folder', folderId: folder.id })}
                    onContextMenu={(e) => openDefaultContextMenu(folder.name, { type: 'folder', folderId: folder.id }, e)}
                  />
                ))}
              </SortableContext>
            </DndContext>
          ) : (
            <p className="px-2 py-1 text-xs text-[color:var(--color-muted-foreground)]">{t('common.noFolders')}</p>
          )}
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-1.5 px-2 text-[10px] font-medium uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('common.tags')}</div>
        <div className="space-y-1">
          {tags.length > 0 ? (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleTagDragEnd}>
              <SortableContext items={tags.map((tag) => tag.id)} strategy={verticalListSortingStrategy}>
                {tags.map((tag) => (
                  <SortableTagNavItem
                    key={tag.id}
                    tag={tag}
                    count={counts.byTag[tag.id] ?? 0}
                    active={isActiveFilter(activeFilter, { type: 'tag', tagId: tag.id })}
                    onClick={() => onChangeFilter({ type: 'tag', tagId: tag.id })}
                    onContextMenu={(e) => openDefaultContextMenu(tag.name, { type: 'tag', tagId: tag.id }, e)}
                  />
                ))}
              </SortableContext>
            </DndContext>
          ) : (
            <p className="px-2 py-1 text-xs text-[color:var(--color-muted-foreground)]">{t('common.noTags')}</p>
          )}
        </div>
      </div>

      {defaultContextMenu && (
        <SidebarDefaultContextMenu
          x={defaultContextMenu.x}
          y={defaultContextMenu.y}
          label={defaultContextMenu.label}
          isDefault={isSameDefaultFilter(defaultContextMenu.filter)}
          onSetDefault={() => onSetStartupDefaultFilter(defaultContextMenu.filter)}
          onClearDefault={() => onSetStartupDefaultFilter(undefined)}
          onClose={() => setDefaultContextMenu(null)}
        />
      )}
    </aside>
  )
}
