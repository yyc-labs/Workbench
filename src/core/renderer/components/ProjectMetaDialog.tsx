import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, FolderTree, Palette, Tag, X } from 'lucide-react'
import type { ProjectAccentKey, ProjectFolder, ProjectInfo, ProjectTag } from '../../shared/types'
import { PROJECT_ACCENT_KEYS } from '../../shared/types/project'
import { useI18n } from '../i18n'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Tooltip } from './ui/tooltip'
import { projectDisplayName, projectDisplayType } from '../lib/projectDisplay'

interface ProjectMetaDialogProps {
  open: boolean
  project: ProjectInfo
  folders: ProjectFolder[]
  tags: ProjectTag[]
  onClose: () => void
  onAssignFolder: (projectId: string, folderId?: string) => Promise<void>
  onSetProjectTags: (projectId: string, tagIds: string[]) => Promise<void>
  onSetProjectCustomName: (projectId: string, customName?: string) => Promise<void>
  onSetProjectCustomType: (projectId: string, customType?: string) => Promise<void>
  onSetProjectColor: (projectId: string, color?: ProjectAccentKey) => Promise<void>
}

export function ProjectMetaDialog({ open, project, folders, tags, onClose, onAssignFolder, onSetProjectTags, onSetProjectCustomName, onSetProjectCustomType, onSetProjectColor }: ProjectMetaDialogProps) {
  const { t } = useI18n()
  const [selectedFolderId, setSelectedFolderId] = useState<string | undefined>(project.folderId)
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(project.tagIds ?? [])
  const [customName, setCustomName] = useState(project.customName ?? '')
  const [customType, setCustomType] = useState(project.customType ?? '')
  const [accent, setAccent] = useState<ProjectAccentKey | undefined>(project.color)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, open])

  const selectedFolderName = !selectedFolderId ? t('common.uncategorized') : (folders.find((folder) => folder.id === selectedFolderId)?.name ?? t('common.uncategorized'))

  if (!open) return null

  const handleToggleTag = (tagId: string) => {
    setSelectedTagIds((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]))
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await onSetProjectCustomName(project.id, customName)
      await onSetProjectCustomType(project.id, customType)
      await onSetProjectColor(project.id, accent)
      await onAssignFolder(project.id, selectedFolderId)
      await onSetProjectTags(project.id, selectedTagIds)
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center px-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/25 backdrop-blur-[1px]"
        onPointerDown={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
      />
      <div
        className="relative z-[1001] max-h-[78vh] w-full max-w-[520px] overflow-y-auto rounded-[20px] border p-5"
        style={{
          background: 'var(--color-popover)',
          borderColor: 'var(--color-border)',
          boxShadow: 'var(--shadow-popover)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="section-label mb-1">{t('projectMeta.title')}</p>
            <h2 className="truncate text-lg font-semibold text-[color:var(--color-foreground)]">{projectDisplayName(project)}</h2>
            <p className="mt-1 truncate text-xs text-[color:var(--color-muted-foreground)]">{project.path}</p>
          </div>
          <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onClose} title={t('common.close')}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <section className="mb-4 space-y-3">
          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-[12px] font-medium text-[color:var(--color-muted-foreground)]">{t('projectMeta.titleLabel')}</p>
              <button type="button" className="text-[11px] text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]" onClick={() => setCustomName('')}>
                {t('projectMeta.useDefault', { value: project.name })}
              </button>
            </div>
            <Input value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder={project.name} className="h-9 rounded-[12px] px-3 text-sm" disabled={saving} />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-[12px] font-medium text-[color:var(--color-muted-foreground)]">{t('projectMeta.projectTypeLabel')}</p>
              <button type="button" className="text-[11px] text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]" onClick={() => setCustomType('')}>
                {t('projectMeta.useDefault', { value: project.type || t('common.unknown') })}
              </button>
            </div>
            <Input value={customType} onChange={(e) => setCustomType(e.target.value)} placeholder={projectDisplayType(project) || t('common.unknown')} className="h-9 rounded-[12px] px-3 text-sm" disabled={saving} />
            <p className="mt-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('projectMeta.autoDetectedTypeHint')}</p>
          </div>

          <div>
            <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-[color:var(--color-muted-foreground)]">
              <Palette className="h-3.5 w-3.5" />
              {t('projectMeta.colorLabel')}
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-[14px] border p-2" style={{ borderColor: 'var(--color-border)' }}>
              <button
                type="button"
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${!accent ? 'text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                style={{
                  borderColor: !accent ? 'color-mix(in srgb, var(--color-primary) 40%, transparent)' : 'var(--color-border)',
                  background: !accent ? 'color-mix(in srgb, var(--color-primary) 12%, transparent)' : 'transparent',
                }}
                onClick={() => setAccent(undefined)}
              >
                {t('projectMeta.colorAuto')}
                {!accent && <Check className="h-3.5 w-3.5 text-primary" />}
              </button>
              {PROJECT_ACCENT_KEYS.map((key) => {
                const active = accent === key
                const color = `var(--project-accent-${key})`
                return (
                  <button
                    key={key}
                    type="button"
                    aria-label={t(`projectMeta.colorNames.${key}`)}
                    title={t(`projectMeta.colorNames.${key}`)}
                    className={`relative h-7 w-7 rounded-full transition-transform hover:scale-105 ${active ? 'ring-2 ring-offset-2' : ''}`}
                    style={
                      {
                        background: `linear-gradient(160deg, color-mix(in srgb, ${color} 85%, white), ${color})`,
                        '--tw-ring-color': color,
                        '--tw-ring-offset-color': 'var(--color-popover)',
                      } as React.CSSProperties
                    }
                    onClick={() => setAccent(key)}
                  >
                    {active && <Check className="absolute inset-0 m-auto h-3.5 w-3.5 text-white" />}
                  </button>
                )
              })}
            </div>
            <p className="mt-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('projectMeta.colorAutoHint')}</p>
          </div>
        </section>

        <section className="mb-4">
          <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-[color:var(--color-muted-foreground)]">
            <FolderTree className="h-3.5 w-3.5" />
            {t('projectMeta.folderLabel')}
          </div>
          <div className="max-h-[150px] overflow-y-auto rounded-[14px] border p-2" style={{ borderColor: 'var(--color-border)' }}>
            <button
              type="button"
              className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-sm transition-colors ${!selectedFolderId ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'}`}
              onClick={() => setSelectedFolderId(undefined)}
            >
              <span>{t('common.uncategorized')}</span>
              {!selectedFolderId && <Check className="h-4 w-4 text-primary" />}
            </button>
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className={`mt-1 flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-sm transition-colors ${
                  selectedFolderId === folder.id ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]'
                }`}
                onClick={() => setSelectedFolderId(folder.id)}
              >
                <span className="inline-flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full" style={{ background: folder.color || 'var(--color-primary)' }} />
                  {folder.name}
                </span>
                {selectedFolderId === folder.id && <Check className="h-4 w-4 text-primary" />}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-[color:var(--color-muted-foreground)]">{t('projectMeta.currentFolder', { value: selectedFolderName })}</p>
        </section>

        <section>
          <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-[color:var(--color-muted-foreground)]">
            <Tag className="h-3.5 w-3.5" />
            {t('projectMeta.tagsLabel')}
          </div>
          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-2 rounded-[14px] border p-2" style={{ borderColor: 'var(--color-border)' }}>
              {tags.map((tag) => {
                const active = selectedTagIds.includes(tag.id)
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${active ? 'text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                    style={{
                      borderColor: active ? 'color-mix(in srgb, var(--color-primary) 40%, transparent)' : 'var(--color-border)',
                      background: active ? 'color-mix(in srgb, var(--color-primary) 12%, transparent)' : 'transparent',
                    }}
                    onClick={() => handleToggleTag(tag.id)}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: tag.color || 'var(--color-primary)' }} />
                    {tag.name}
                    {active && <Check className="h-3.5 w-3.5 text-primary" />}
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="rounded-[14px] border px-3 py-4 text-sm text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
              {t('projectMeta.noTagsHint')}
            </div>
          )}
        </section>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" className="h-9 rounded-full px-4" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button className="h-9 rounded-full px-4" onClick={handleSave} disabled={saving}>
            {saving ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

interface WorkspaceManagerDialogProps {
  open: boolean
  folders: ProjectFolder[]
  tags: ProjectTag[]
  onClose: () => void
  onCreateFolder: (name: string, color?: string) => Promise<void>
  onRenameFolder: (folderId: string, name: string) => Promise<void>
  onSetFolderColor: (folderId: string, color?: string) => Promise<void>
  onRemoveFolder: (folderId: string) => Promise<void>
  onCreateTag: (name: string, color?: string) => Promise<void>
  onRenameTag: (tagId: string, name: string) => Promise<void>
  onSetTagColor: (tagId: string, color?: string) => Promise<void>
  onRemoveTag: (tagId: string) => Promise<void>
}

function ManagerRow({ id, name, color, onRename, onRemove, onSetColor }: { id: string; name: string; color?: string; onRename: (id: string, name: string) => Promise<void>; onRemove: (id: string) => Promise<void>; onSetColor: (id: string, color?: string) => Promise<void> }) {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const [nextName, setNextName] = useState(name)
  const [saving, setSaving] = useState(false)
  const [palettePos, setPalettePos] = useState<{ x: number; y: number } | null>(null)
  const paletteRef = useRef<HTMLDivElement | null>(null)
  const dotButtonRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!palettePos) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (paletteRef.current?.contains(target) || dotButtonRef.current?.contains(target)) return
      setPalettePos(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [palettePos])

  const handleSave = async () => {
    const trimmed = nextName.trim()
    if (!trimmed || trimmed === name) {
      setEditing(false)
      setNextName(name)
      return
    }
    setSaving(true)
    try {
      await onRename(id, trimmed)
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex items-center gap-2 rounded-[12px] px-2 py-1.5 hover:bg-[color:var(--color-accent)]">
      <div className="relative shrink-0">
        <Tooltip content={t('projectMeta.colorPickHint')} side="right" disabled={Boolean(palettePos)}>
          <button
            ref={dotButtonRef}
            type="button"
            aria-label={t('projectMeta.colorLabel')}
            className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-[color:var(--color-accent)] hover:ring-2 hover:ring-[color:var(--color-border)]"
            onClick={() => {
              if (palettePos) {
                setPalettePos(null)
                return
              }
              const rect = dotButtonRef.current?.getBoundingClientRect()
              if (rect) setPalettePos({ x: rect.left - 8, y: rect.bottom + 6 })
            }}
          >
            <span className="h-2 w-2 rounded-full" style={{ background: color || 'var(--color-primary)' }} />
          </button>
        </Tooltip>
        {palettePos &&
          createPortal(
            <div ref={paletteRef} className="fixed z-[1100] flex gap-1.5 rounded-[12px] border p-2" style={{ left: palettePos.x, top: palettePos.y, background: 'var(--color-popover)', borderColor: 'var(--color-border)', boxShadow: 'var(--shadow-popover)' }}>
              {PROJECT_ACCENT_KEYS.map((key) => {
                const swatchColor = `var(--project-accent-${key})`
                const active = color === swatchColor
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
                      void onSetColor(id, active ? undefined : swatchColor)
                      setPalettePos(null)
                    }}
                  />
                )
              })}
            </div>,
            document.body,
          )}
      </div>
      {editing ? (
        <Input
          value={nextName}
          onChange={(e) => setNextName(e.target.value)}
          className="h-8 rounded-[10px] px-2 text-sm"
          disabled={saving}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSave()
            if (e.key === 'Escape') {
              setEditing(false)
              setNextName(name)
            }
          }}
          autoFocus
        />
      ) : (
        <button type="button" className="min-w-0 flex-1 truncate text-left text-sm text-[color:var(--color-foreground)]" onClick={() => setEditing(true)} title={t('common.rename')}>
          {name}
        </button>
      )}
      {editing ? (
        <Button size="sm" className="h-7 rounded-full px-2.5 text-xs" onClick={() => void handleSave()} disabled={saving}>
          {t('common.save')}
        </Button>
      ) : (
        <Button variant="ghost" size="sm" className="h-7 rounded-full px-2.5 text-xs text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]" onClick={() => void onRemove(id)}>
          {t('common.delete')}
        </Button>
      )}
    </div>
  )
}

function CreateRow({ placeholder, buttonLabel, onCreate }: { placeholder: string; buttonLabel: string; onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    setCreating(true)
    try {
      await onCreate(trimmed)
      setName('')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="mt-2 flex items-center gap-2">
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="h-8 rounded-[10px] px-3 text-sm"
        placeholder={placeholder}
        disabled={creating}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void handleCreate()
        }}
      />
      <Button size="sm" className="h-8 rounded-full px-3" onClick={() => void handleCreate()} disabled={creating}>
        {buttonLabel}
      </Button>
    </div>
  )
}

export function WorkspaceManagerDialog({ open, folders, tags, onClose, onCreateFolder, onRenameFolder, onSetFolderColor, onRemoveFolder, onCreateTag, onRenameTag, onSetTagColor, onRemoveTag }: WorkspaceManagerDialogProps) {
  const { t } = useI18n()
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, open])

  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center px-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/25 backdrop-blur-[1px]"
        onPointerDown={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
      />
      <div
        className="relative z-[1001] w-full max-w-[720px] rounded-[20px] border p-5"
        style={{
          background: 'var(--color-popover)',
          borderColor: 'var(--color-border)',
          boxShadow: 'var(--shadow-popover)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <p className="section-label mb-1">{t('workspaceManager.title')}</p>
            <h2 className="text-lg font-semibold text-[color:var(--color-foreground)]">{t('workspaceManager.heading')}</h2>
          </div>
          <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onClose} title={t('common.close')}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <section className="rounded-[16px] border p-3" style={{ borderColor: 'var(--color-border)' }}>
            <div className="mb-2 flex items-center gap-2 text-sm font-medium text-[color:var(--color-foreground)]">
              <FolderTree className="h-4 w-4 text-primary" />
              {t('common.folders')}
            </div>
            <div className="max-h-[280px] space-y-1 overflow-auto pr-1">
              {folders.map((folder) => (
                <ManagerRow key={folder.id} id={folder.id} name={folder.name} color={folder.color} onRename={onRenameFolder} onRemove={onRemoveFolder} onSetColor={onSetFolderColor} />
              ))}
              {folders.length === 0 && <p className="px-2 py-3 text-sm text-[color:var(--color-muted-foreground)]">{t('workspaceManager.noFoldersYet')}</p>}
            </div>
            <CreateRow placeholder={t('workspaceManager.newFolderName')} buttonLabel={t('common.add')} onCreate={(name) => onCreateFolder(name)} />
          </section>

          <section className="rounded-[16px] border p-3" style={{ borderColor: 'var(--color-border)' }}>
            <div className="mb-2 flex items-center gap-2 text-sm font-medium text-[color:var(--color-foreground)]">
              <Tag className="h-4 w-4 text-primary" />
              {t('common.tags')}
            </div>
            <div className="max-h-[280px] space-y-1 overflow-auto pr-1">
              {tags.map((tag) => (
                <ManagerRow key={tag.id} id={tag.id} name={tag.name} color={tag.color} onRename={onRenameTag} onRemove={onRemoveTag} onSetColor={onSetTagColor} />
              ))}
              {tags.length === 0 && <p className="px-2 py-3 text-sm text-[color:var(--color-muted-foreground)]">{t('workspaceManager.noTagsYet')}</p>}
            </div>
            <CreateRow placeholder={t('workspaceManager.newTagName')} buttonLabel={t('common.add')} onCreate={(name) => onCreateTag(name)} />
          </section>
        </div>
      </div>
    </div>,
    document.body,
  )
}
