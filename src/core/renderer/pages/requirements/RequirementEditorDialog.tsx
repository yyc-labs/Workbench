import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { resolveScheduleAt } from '../../../shared/requirement/requirement.rules'
import type { RequirementPriority, RequirementScheduleMode } from '../../../shared/types/requirement'
import { ModalShell } from '../../components/ModalShell'
import type { InterpolationValues } from '../../i18n/messages'
import { insertAtTextareaCursor, pasteRequirementImage } from './requirement.imagePaste'
import { REQUIREMENT_PRIORITY_KEYS, requirementPriorityLabel, requirementScheduleLabel } from './requirementPage.utils'

const SCHEDULE_MODES: RequirementScheduleMode[] = ['today', 'tonight', 'tomorrow', 'weekend', 'clear']

export type RequirementDraft = {
  title: string
  contentMd: string
  tags: string[]
  priority: RequirementPriority
  scheduledAt: number | null
}

type RequirementEditorDialogProps = {
  open: boolean
  /** 项目根路径，缺失时正文不支持粘贴图片。 */
  projectPath?: string
  onClose: () => void
  onSubmit: (draft: RequirementDraft) => Promise<void>
  t: (key: string, values?: InterpolationValues) => string
}

/**
 * 头部「记一条」的全字段新建弹窗；编辑已有需求不再走这里，
 * 而是把正文填回中栏输入框（见 RequirementsPage 的编辑回填 + 暂存队列）。
 */
export function RequirementEditorDialog({ open, projectPath, onClose, onSubmit, t }: RequirementEditorDialogProps) {
  const [title, setTitle] = useState('')
  const [contentMd, setContentMd] = useState('')
  const [tagText, setTagText] = useState('')
  const [priority, setPriority] = useState<RequirementPriority>('normal')
  const [scheduledAt, setScheduledAt] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [pasting, setPasting] = useState(false)
  const bodyRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setContentMd('')
    setTagText('')
    setPriority('normal')
    setScheduledAt(null)
  }, [open])

  const submit = async () => {
    if (!title.trim() || saving) return
    setSaving(true)
    try {
      await onSubmit({ title: title.trim(), contentMd, tags: parseTags(tagText), priority, scheduledAt })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  const applySchedule = (modeValue: RequirementScheduleMode) => {
    setScheduledAt(resolveScheduleAt(modeValue))
  }

  // 正文支持直接粘贴图片：落盘到项目 .attachments，只把 Markdown 引用写进文本。
  const handlePasteImage = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!projectPath || !event.clipboardData) return
    const items = Array.from(event.clipboardData.items)
    const hasImageItem = items.some((item) => item.type.startsWith('image/'))
    // 带文字的粘贴一律走原生文本插入：Office/浏览器复制常顺带位图格式，
    // 同步编码整张剪贴板位图会让大段文本粘贴卡死，还会把文本错存成图片。
    const hasText = items.some((item) => item.type.startsWith('text/')) || Boolean(event.clipboardData.getData('text/plain'))
    if (hasText && !hasImageItem) return

    // 无文字或声明了图片项：走图片落盘。剪贴板里没有位图时 pasteRequirementImage 返回 null，不会误插。
    event.preventDefault()
    setPasting(true)
    const nativeEvent = event.nativeEvent
    // 让出一帧，「正在保存图片…」先画出来，再做位图编码与落盘。
    window.setTimeout(() => {
      void pasteRequirementImage(projectPath, nativeEvent)
        .then((reference) => {
          if (!reference) return
          const element = bodyRef.current
          setContentMd((prev) => (element ? insertAtTextareaCursor(element, prev, `${reference}\n`) : `${prev}${reference}\n`))
        })
        .catch(() => {
          // 落盘失败时保持正文原样，用户可重试
        })
        .finally(() => setPasting(false))
    }, 0)
  }

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[720px]" ariaLabel={t('requirement.editor.createTitle')}>
      <div className="flex max-h-[76vh] flex-col gap-4 p-5">
        <h3 className="shrink-0 text-sm font-semibold text-[color:var(--color-foreground)]">{t('requirement.editor.createTitle')}</h3>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('requirement.editor.titlePlaceholder')}
            className="w-full rounded-xl border border-[color:var(--color-border)] bg-transparent px-3 py-2 text-sm text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
          />
          <textarea
            ref={bodyRef}
            value={contentMd}
            onChange={(event) => setContentMd(event.target.value)}
            onPaste={handlePasteImage}
            placeholder={pasting ? t('requirement.quickSavingImage') : t('requirement.editor.bodyPlaceholder')}
            rows={10}
            disabled={pasting}
            className="min-h-[180px] w-full resize-y rounded-xl border border-[color:var(--color-border)] bg-transparent px-3 py-2 text-xs leading-relaxed text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
          />
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
            {SCHEDULE_MODES.map((modeValue) => (
              <button key={modeValue} type="button" onClick={() => applySchedule(modeValue)} className="rounded-full bg-[color:var(--color-muted)] px-2.5 py-1 transition-colors hover:text-[color:var(--color-foreground)]">
                {t(`requirement.day.${modeValue}`)}
              </button>
            ))}
            <span className="ml-1">{requirementScheduleLabel(scheduledAt, t)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {REQUIREMENT_PRIORITY_KEYS.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setPriority(option)}
                className={`rounded-full px-2.5 py-1 text-[11px] transition-colors ${priority === option ? 'bg-primary text-white' : 'bg-[color:var(--color-muted)] text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
              >
                {requirementPriorityLabel(option, t)}
              </button>
            ))}
          </div>
          <input
            value={tagText}
            onChange={(event) => setTagText(event.target.value)}
            placeholder={t('requirement.editor.tagsPlaceholder')}
            className="w-full rounded-xl border border-[color:var(--color-border)] bg-transparent px-3 py-2 text-xs text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
          />
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!title.trim() || saving}
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {t('common.save')}
          </button>
        </div>
      </div>
    </ModalShell>
  )
}

function parseTags(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，\s]+/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ].slice(0, 12)
}
