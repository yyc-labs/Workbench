import { ClipboardCopy, FolderOpen, Pencil, Send, Trash2 } from 'lucide-react'
import { useMemo, useRef } from 'react'
import { canMoveRequirementStatus, REQUIREMENT_LOCAL_AGENT_ID } from '../../../shared/requirement/requirement.rules'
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

type RequirementDetailViewProps = {
  requirement: Requirement
  busy: boolean
  /** 正文按 Markdown 渲染需要项目根，用于解析图片与文件链接。 */
  projectPath: string
  /** 正文里的文件链接：点一下在中间查看区就地预览。 */
  onPreviewFile: (relativePath: string) => void
  /** 正文里的文件夹引用（`src/`）：中间查看区没法预览目录，改为在系统文件管理器里打开。 */
  onRevealPath: (relativePath: string) => void
  onEdit: () => void
  onDelete: () => void
  onStatusChange: (status: RequirementStatus) => void
  onPriorityChange: (priority: Requirement['priority']) => void
  onSchedule: (mode: RequirementScheduleMode) => void
  onDispatch: () => void
  onCopyPrompt: () => void
  onOpenSessions: () => void
  /** 跳转会话要现扫现认，把「扫描中 / 没认出来」如实反馈给这条链接，而不是默默跳到列表页。 */
  dispatchSessionState: 'idle' | 'busy' | 'miss'
  onRevealDir: () => void
  t: (key: string, values?: InterpolationValues) => string
  formatDateTime: (value: number) => string
}

function MetaGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{label}</span>
      {children}
    </div>
  )
}

function Chip({ active, label, onClick, disabled }: { active: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
        active ? 'border-transparent bg-primary text-white' : 'border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'
      } disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {label}
    </button>
  )
}

/** 中间查看区的需求视图：头部信息条承载状态/排期/优先级流转，正文按 Markdown 铺满剩余高度。 */
export function RequirementDetailView({ requirement, busy, projectPath, onPreviewFile, onRevealPath, onEdit, onDelete, onStatusChange, onPriorityChange, onSchedule, onDispatch, onCopyPrompt, onOpenSessions, dispatchSessionState, onRevealDir, t, formatDateTime }: RequirementDetailViewProps) {
  const effectiveTheme = useEffectiveTheme()
  const previewRootRef = useRef<HTMLDivElement | null>(null)
  // 正文里的图片引用相对需求文件目录写（.attachments/xxx.png），渲染时需要告知「当前文件」。
  const activeRelativePath = `${REQUIREMENT_BODY_DIRECTORY}/${requirement.id}.md`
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
            if (target.kind === 'directory') {
              onRevealPath(target.relativePath)
              return
            }
            if (target.kind !== 'file') return
            onPreviewFile(target.relativePath)
          })
        },
      }),
    [activeRelativePath, effectiveTheme, onPreviewFile, onRevealPath, projectPath],
  )

  const reachable = REQUIREMENT_STATUS_KEYS.filter((status) => status !== requirement.status && canMoveRequirementStatus(requirement.status, status))

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 px-4 py-3.5">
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
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
          <span className={`rounded-full px-2 py-0.5 ${requirementStatusClasses(requirement.status)}`}>{requirementStatusLabel(requirement.status, t)}</span>
          <span>{requirementScheduleLabel(requirement.scheduledAt, t)}</span>
          <span>· {t('requirement.detail.updatedAt', { time: formatDateTime(requirement.updatedAt) })}</span>
        </div>
      </div>

      <div className="shrink-0 rounded-2xl border border-[color:var(--color-border)]/60 bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <MetaGroup label={t('requirement.detail.statusSection')}>
            {reachable.map((status) => (
              <Chip key={status} active={false} label={requirementStatusLabel(status, t)} onClick={() => onStatusChange(status)} disabled={busy} />
            ))}
            {reachable.length === 0 && <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('requirement.detail.noNextStatus')}</span>}
          </MetaGroup>
          <MetaGroup label={t('requirement.detail.scheduleSection')}>
            {SCHEDULE_MODES.map((mode) => (
              <Chip key={mode} active={false} label={t(`requirement.day.${mode}`)} onClick={() => onSchedule(mode)} disabled={busy} />
            ))}
          </MetaGroup>
          <MetaGroup label={t('requirement.detail.prioritySection')}>
            {REQUIREMENT_PRIORITY_KEYS.map((priority) => (
              <Chip key={priority} active={requirement.priority === priority} label={requirementPriorityLabel(priority, t)} onClick={() => onPriorityChange(priority)} disabled={busy} />
            ))}
          </MetaGroup>
        </div>
        {NEXT_STEP_HINT[requirement.status] && <p className="mt-2 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t(NEXT_STEP_HINT[requirement.status] ?? '')}</p>}
      </div>

      <div ref={previewRootRef} className="requirements-markdown-body requirements-markdown-body--roomy min-h-0 flex-1 overflow-y-auto rounded-2xl border border-[color:var(--color-border)]/60 bg-[color:var(--color-background-sunken)]/45">
        {requirement.contentMd ? (
          <article className="code-markdown-content">
            <MarkdownPreviewSurface content={requirement.contentMd} components={markdownComponents} forceRenderAllBlocks previewRootRef={previewRootRef} />
          </article>
        ) : (
          <p className="px-3 py-3 text-xs text-[color:var(--color-muted-foreground)]">{t('requirement.detail.bodyEmpty')}</p>
        )}
      </div>

      <div className="shrink-0 border-t border-[color:var(--color-border)]/60 pt-2.5">
        {requirement.dispatch ? (
          <div className="mb-2 rounded-xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">
            <p>
              {t('requirement.detail.dispatchSection')}：{requirement.dispatch.agent === REQUIREMENT_LOCAL_AGENT_ID ? t('requirement.dispatch.localAgent') : requirement.dispatch.agent} · {formatDateTime(requirement.dispatch.dispatchedAt)} · {t(`requirement.dispatch.mechanism.${requirement.dispatch.mechanism}`)}
            </p>
            {!requirement.dispatch.launched && <p className="mt-1 text-[color:var(--color-warning)]">{t('requirement.dispatch.manualHint')}</p>}
            {requirement.dispatch.launched && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <button type="button" onClick={onOpenSessions} disabled={dispatchSessionState === 'busy'} className="inline-flex items-center gap-1 text-[color:var(--color-primary)] hover:underline disabled:cursor-progress disabled:opacity-60">
                  {t(dispatchSessionState === 'busy' ? 'requirement.dispatch.locatingSession' : 'requirement.dispatch.openSessions')}
                </button>
                {dispatchSessionState === 'miss' && <span className="text-[color:var(--color-muted-foreground)]/80">{t('requirement.dispatch.sessionMiss')}</span>}
              </div>
            )}
          </div>
        ) : null}
        <div className="flex items-start gap-1.5">
          <button type="button" onClick={onDispatch} disabled={busy} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50">
            <Send className="h-3.5 w-3.5" />
            {t('requirement.action.dispatch')}
          </button>
          <button type="button" onClick={onCopyPrompt} disabled={busy} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
            <ClipboardCopy className="h-3.5 w-3.5" />
            {t('requirement.action.copyPrompt')}
          </button>
          <button type="button" onClick={onRevealDir} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
            <FolderOpen className="h-3.5 w-3.5" />
            {t('requirement.action.openDir')}
          </button>
          {/* 引用与按钮同排、靠右；放不下就横向滚动（h-10 给 10px 滚动条留位，避免 overflow-x 撑出伪纵向滚动）。 */}
          {requirement.links.length > 0 && (
            <div className="ml-auto flex h-10 min-w-0 items-start gap-1.5 overflow-x-auto">
              {requirement.links.map((link) => (
                <span key={link.href} className="inline-flex h-7 shrink-0 max-w-[220px] items-center gap-1 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-2 py-1 text-[11px] text-[color:var(--color-muted-foreground)]">
                  <span className="truncate">{link.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
