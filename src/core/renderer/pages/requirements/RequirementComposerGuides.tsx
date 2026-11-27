import { ArrowUpToLine, Layers, Pencil, Trash2, X } from 'lucide-react'
import type { InterpolationValues } from '../../i18n/messages'
import type { RequirementComposerQueueItem } from './requirementPage.draft'

type RequirementComposerGuidesProps = {
  /** 编辑态：非空时显示「正在编辑」引导条（标题就地改，正文在下面的输入框里）。 */
  editing: { requirementId: string } | null
  editingTitle: string
  onEditingTitleChange: (title: string) => void
  onExitEdit: () => void
  /** 被挤下去的草稿队列（队首最早）。 */
  queue: RequirementComposerQueueItem[]
  requirementLabel: (requirementId: string) => string
  onRestore: (item: RequirementComposerQueueItem) => void
  onRemove: (item: RequirementComposerQueueItem) => void
  t: (key: string, values?: InterpolationValues) => string
}

function previewText(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item)
  return line?.slice(0, 42) ?? ''
}

/**
 * 输入框上方的轻量引导区：一条编辑态横幅 + 暂存草稿队列。
 * 只是提示与入口，不催保存；取回=与输入框内容交换，当前内容回到队列。
 */
export function RequirementComposerGuides({ editing, editingTitle, onEditingTitleChange, onExitEdit, queue, requirementLabel, onRestore, onRemove, t }: RequirementComposerGuidesProps) {
  if (!editing && queue.length === 0) return null
  return (
    <div className="shrink-0 space-y-1.5 px-3 pt-3">
      {editing && (
        <div className="flex items-center gap-2 rounded-xl bg-[color:var(--color-primary)]/8 px-3 py-1.5 text-[11px] text-[color:var(--color-foreground)] ring-1 ring-inset ring-[color:var(--color-primary)]/20">
          <Pencil className="h-3 w-3 shrink-0 text-[color:var(--color-primary)]" />
          <input
            value={editingTitle}
            onChange={(event) => onEditingTitleChange(event.target.value)}
            placeholder={t('requirement.editor.titlePlaceholder')}
            aria-label={t('requirement.generate.titleField')}
            className="min-w-0 flex-1 bg-transparent text-xs text-[color:var(--color-foreground)] outline-none placeholder:text-[color:var(--color-muted-foreground)]"
          />
          <span className="hidden shrink-0 text-[10px] text-[color:var(--color-muted-foreground)] min-[900px]:inline">{t('requirement.editing.hint')}</span>
          <button
            type="button"
            onClick={onExitEdit}
            title={t('requirement.editing.exit')}
            aria-label={t('requirement.editing.exit')}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-card)] hover:text-[color:var(--color-foreground)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
      {queue.length > 0 && (
        <div className="max-h-[104px] space-y-1 overflow-y-auto rounded-xl bg-[color:var(--color-background-sunken)]/55 px-2 py-1.5">
          <p className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">
            <Layers className="h-3 w-3" />
            {t('requirement.queue.label', { count: queue.length })}
          </p>
          {queue.map((item) => (
            <div key={item.id} className="flex items-center gap-1.5 text-[11px]">
              <span className="min-w-0 flex-1 truncate text-[color:var(--color-foreground)]" title={previewText(item.text)}>
                {item.requirementId ? (
                  <span className="inline-flex items-center gap-1">
                    <Pencil className="h-2.5 w-2.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
                    <span className="truncate">{requirementLabel(item.requirementId) || previewText(item.text)}</span>
                  </span>
                ) : (
                  previewText(item.text)
                )}
              </span>
              <button
                type="button"
                onClick={() => onRestore(item)}
                title={t('requirement.queue.restore')}
                aria-label={t('requirement.queue.restore')}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-card)] hover:text-[color:var(--color-foreground)]"
              >
                <ArrowUpToLine className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => onRemove(item)}
                title={t('requirement.queue.remove')}
                aria-label={t('requirement.queue.remove')}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-card)] hover:text-[color:var(--color-destructive)]"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
