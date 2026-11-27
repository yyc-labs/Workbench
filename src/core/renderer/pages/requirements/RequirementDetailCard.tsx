import { ClipboardCopy, ExternalLink, FileText, FolderOpen, Pencil, Send, Trash2 } from 'lucide-react'
import { useMemo, useRef } from 'react'
import { canMoveRequirementStatus } from '../../../shared/requirement/requirement.rules'
import type { Requirement, RequirementScheduleMode, RequirementStatus } from '../../../shared/types/requirement'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import type { InterpolationValues } from '../../i18n/messages'
import { createMarkdownComponents } from '../code/code.markdown'
import { resolveMarkdownLinkTargetWithRootFallback } from '../code/code.markdownLinkTarget'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { REQUIREMENT_BODY_DIRECTORY } from './requirement.imagePaste'
import { REQUIREMENT_PRIORITY_KEYS, REQUIREMENT_STATUS_KEYS, requirementPriorityLabel, requirementScheduleLabel, requirementStatusClasses, requirementStatusLabel } from './requirementPage.utils'

const SCHEDULE_MODES: RequirementScheduleMode[] = ['today', 'tonight', 'tomorrow', 'weekend', 'clear']
const NEXT_STEP_HINT: Partial<Record<RequirementStatus, string>> = {
  dispatched: 'requirement.detail.dispatchedHint',
  verifying: 'requirement.detail.verifyingHint',
}

type RequirementDetailCardProps = {
  requirement: Requirement | null
  busy: boolean
  /** 正文按 Markdown 渲染需要项目根，用于解析图片与文件链接。 */
  projectPath: string
  onEdit: () => void
  onDelete: () => void
  onStatusChange: (status: RequirementStatus) => void
  onPriorityChange: (priority: Requirement['priority']) => void
  onSchedule: (mode: RequirementScheduleMode) => void
  onDispatch: () => void
  onCopyPrompt: () => void
  onOpenSessions: () => void
  onRevealDir: () => void
  t: (key: string, values?: InterpolationValues) => string
  formatDateTime: (value: number) => string
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h4 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{children}</h4>
}

function Chip({ active, label, onClick, disabled }: { active: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full border border-[color:var(--color-border)]/60 px-2.5 py-1 text-[11px] transition-colors ${active ? 'border-transparent bg-primary text-white' : 'bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'} disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {label}
    </button>
  )
}

/** 右栏：选中条目的完整上下文 + 状态流转 + 派发留痕。信息分块，不堆在一个长卡里。 */
export function RequirementDetailCard({ requirement, busy, projectPath, onEdit, onDelete, onStatusChange, onPriorityChange, onSchedule, onDispatch, onCopyPrompt, onOpenSessions, onRevealDir, t, formatDateTime }: RequirementDetailCardProps) {
  const effectiveTheme = useEffectiveTheme()
  const previewRootRef = useRef<HTMLDivElement | null>(null)
  // 正文里的图片引用是相对需求文件目录写的（.attachments/xxx.png），渲染时需要告知「当前文件」。
  const activeRelativePath = requirement ? `${REQUIREMENT_BODY_DIRECTORY}/${requirement.id}.md` : null
  const markdownComponents = useMemo(
    () =>
      createMarkdownComponents({
        projectPath,
        activeRelativePath,
        themeMode: effectiveTheme,
        enableMarkdownSyntaxHighlight: true,
        onProjectFileLinkClick: (relativePath, rootRelativeFallback) => {
          if (!projectPath || !relativePath) return
          void resolveMarkdownLinkTargetWithRootFallback(projectPath, relativePath, rootRelativeFallback).then((target) => {
            if (target.kind !== 'file') return
            void window.electronAPI.openProjectFilePath(projectPath, target.relativePath)
          })
        },
      }),
    [activeRelativePath, effectiveTheme, projectPath],
  )

  if (!requirement) {
    return (
      <section className="surface-card flex h-full min-h-0 flex-col items-center justify-center gap-2 rounded-[20px] p-6 text-center">
        <FileText className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
        <p className="text-sm text-[color:var(--color-foreground)]">{t('requirement.detail.empty')}</p>
        <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.detail.emptyHint')}</p>
      </section>
    )
  }

  const reachable = REQUIREMENT_STATUS_KEYS.filter((status) => status !== requirement.status && canMoveRequirementStatus(requirement.status, status))

  return (
    <section className="surface-card flex h-full min-h-0 flex-col gap-3 overflow-y-auto rounded-[20px] p-4">
      <div className="shrink-0">
        <div className="flex items-start gap-2">
          <h3 className="min-w-0 flex-1 text-base font-semibold leading-snug text-[color:var(--color-foreground)]">{requirement.title}</h3>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onEdit}
              title={t('requirement.action.edit')}
              aria-label={t('requirement.action.edit')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onDelete}
              title={t('requirement.action.delete')}
              aria-label={t('requirement.action.delete')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
          <span className={`rounded-full px-2 py-0.5 ${requirementStatusClasses(requirement.status)}`}>{requirementStatusLabel(requirement.status, t)}</span>
          <span>{requirementScheduleLabel(requirement.scheduledAt, t)}</span>
          <span>· {t('requirement.detail.updatedAt', { time: formatDateTime(requirement.updatedAt) })}</span>
        </div>
      </div>

      <div className="shrink-0 rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
        <SectionTitle>{t('requirement.detail.statusSection')}</SectionTitle>
        <div className="flex flex-wrap gap-1.5">
          {reachable.map((status) => (
            <Chip key={status} active={false} label={requirementStatusLabel(status, t)} onClick={() => onStatusChange(status)} disabled={busy} />
          ))}
        </div>
        {NEXT_STEP_HINT[requirement.status] && <p className="mt-2 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t(NEXT_STEP_HINT[requirement.status] ?? '')}</p>}
      </div>

      <div className="shrink-0 rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
        <SectionTitle>{t('requirement.detail.scheduleSection')}</SectionTitle>
        <div className="flex flex-wrap gap-1.5">
          {SCHEDULE_MODES.map((mode) => (
            <Chip key={mode} active={false} label={t(`requirement.day.${mode}`)} onClick={() => onSchedule(mode)} disabled={busy} />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {REQUIREMENT_PRIORITY_KEYS.map((priority) => (
            <Chip key={priority} active={requirement.priority === priority} label={requirementPriorityLabel(priority, t)} onClick={() => onPriorityChange(priority)} disabled={busy} />
          ))}
        </div>
      </div>

      <div className="min-h-0 shrink-0 rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
        <SectionTitle>{t('requirement.detail.bodySection')}</SectionTitle>
        {requirement.contentMd ? (
          <div ref={previewRootRef} className="requirements-markdown-body max-h-[260px] overflow-y-auto rounded-xl bg-[color:var(--color-card)]/70">
            <article className="code-markdown-content">
              <MarkdownPreviewSurface content={requirement.contentMd} components={markdownComponents} forceRenderAllBlocks previewRootRef={previewRootRef} />
            </article>
          </div>
        ) : (
          <p className="text-xs text-[color:var(--color-muted-foreground)]">{t('requirement.detail.bodyEmpty')}</p>
        )}
        {requirement.links.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {requirement.links.map((link) => (
              <span key={link.href} className="inline-flex max-w-full items-center gap-1 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-2 py-1 text-[11px] text-[color:var(--color-muted-foreground)]">
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span className="truncate">{link.label}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-auto shrink-0 border-t border-[color:var(--color-border)]/60 pt-3">
        <SectionTitle>{t('requirement.detail.dispatchSection')}</SectionTitle>
        {requirement.dispatch ? (
          <div className="mb-2 rounded-xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">
            <p>
              {requirement.dispatch.agent} · {formatDateTime(requirement.dispatch.dispatchedAt)} · {t(`requirement.dispatch.mechanism.${requirement.dispatch.mechanism}`)}
            </p>
            {!requirement.dispatch.launched && <p className="mt-1 text-[color:var(--color-warning)]">{t('requirement.dispatch.manualHint')}</p>}
            {requirement.dispatch.launched && (
              <button type="button" onClick={onOpenSessions} className="mt-1.5 inline-flex items-center gap-1 text-[color:var(--color-primary)] hover:underline">
                {t('requirement.dispatch.openSessions')}
              </button>
            )}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={onDispatch} disabled={busy} className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50">
            <Send className="h-3.5 w-3.5" />
            {t('requirement.action.dispatch')}
          </button>
          <button type="button" onClick={onCopyPrompt} disabled={busy} className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
            <ClipboardCopy className="h-3.5 w-3.5" />
            {t('requirement.action.copyPrompt')}
          </button>
          <button type="button" onClick={onRevealDir} className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
            <FolderOpen className="h-3.5 w-3.5" />
            {t('requirement.action.openDir')}
          </button>
        </div>
      </div>
    </section>
  )
}
