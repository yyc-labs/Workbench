import { ClipboardCopy, ExternalLink, FileText, ListChecks, RefreshCw, Send, X } from 'lucide-react'
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { REQUIREMENT_LOCAL_AGENT_ID } from '../../../shared/requirement/requirement.rules'
import type { Requirement, RequirementStatus, RequirementSummary } from '../../../shared/types/requirement'
import { SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { toast } from '../../components/ui/toast'
import { Tooltip } from '../../components/ui/tooltip'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import type { InterpolationValues } from '../../i18n/messages'
import { useAppStore } from '../../stores/appStore'
import { createMarkdownComponents } from '../code/code.markdown'
import { resolveMarkdownLinkTargetWithRootFallback } from '../code/code.markdownLinkTarget'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { REQUIREMENT_BODY_DIRECTORY } from '../requirements/requirement.imagePaste'
import { isOpenRequirementStatus, requirementPriorityLabel, requirementScheduleLabel, requirementStatusClasses, requirementStatusDotClass, requirementStatusLabel } from '../requirements/requirementPage.utils'
import { ToolbarPopover } from '../sessions/ToolbarPopover'

const EMPTY_SUMMARIES: RequirementSummary[] = []
const COLLAPSED_REQUIREMENT_ITEMS = 8
/** 行内动作的 tip 要即时出现，比 Tooltip 默认 180ms 更快。 */
const ROW_ACTION_TIP_DELAY_MS = 80

/**
 * 折叠轨上的需求条目：页面先选好未完成需求再交给这里渲染成元素。
 * 必须返回元素数组而不是组件节点——空列表要让 CollapsedSidebarRail 真的数到 0，只留展开按钮。
 */
export function renderAgentRequirementRailItems(items: RequirementSummary[], onExpand: () => void): ReactNode[] {
  return items.slice(0, COLLAPSED_REQUIREMENT_ITEMS).map((item) => (
    <SidebarRailItem key={item.id} label={item.title} tooltipSide="left" onClick={onExpand}>
      <span className={`h-2.5 w-2.5 rounded-full ${requirementStatusDotClass(item.status)}`} />
    </SidebarRailItem>
  ))
}

type RequirementFilter = 'open' | 'all'

type AgentRequirementRailProps = {
  projectId: string
  projectPath: string
  /** 当前选中的内置 Agent 会话；派发会作为该会话的新一轮发送，为空则新建。 */
  selectedThreadId: string | null
  /** 当前会话使用的模型；派发沿用它，避免和界面选择不一致。 */
  modelId: string
  /** 有值时禁止派发（例如项目已有运行中的会话），内容直接作为提示展示。 */
  dispatchBlockedHint: string | null
  /** targetProjectId 仅在跨项目派发时给出：绑定会话可能在目标项目里。 */
  onOpenThread: (threadId: string, targetProjectId?: string) => void
  onOpenPage: (requirementId?: string) => void
}

function isDispatchableStatus(status: RequirementStatus): boolean {
  return status !== 'dispatched' && status !== 'verifying' && status !== 'done' && status !== 'dropped'
}

function agentLabel(agent: string | null, localAgentLabel: string): string | null {
  if (!agent) return null
  return agent === REQUIREMENT_LOCAL_AGENT_ID ? localAgentLabel : agent
}

function IconAction({ label, icon, onClick, spinning }: { label: string; icon: React.ReactNode; onClick: () => void; spinning?: boolean }) {
  return (
    <Tooltip content={label} delayMs={ROW_ACTION_TIP_DELAY_MS}>
      <button type="button" onClick={onClick} aria-label={label} className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
        <span className={spinning ? 'animate-spin' : undefined}>{icon}</span>
      </button>
    </Tooltip>
  )
}

/** Agent 页右栏的需求池：行内只留摘要与派发动作，正文在侧向悬浮卡片里看。 */
export function AgentRequirementRail({ projectId, projectPath, selectedThreadId, modelId, dispatchBlockedHint, onOpenThread, onOpenPage }: AgentRequirementRailProps) {
  const { t, formatDateTime } = useI18n()
  const summaries = useAppStore((state) => state.requirementSummariesByProjectId[projectId] ?? EMPTY_SUMMARIES)
  const listStatus = useAppStore((state) => state.requirementListStatusByProjectId[projectId] ?? 'idle')
  const busyId = useAppStore((state) => state.requirementBusyId)
  const requirementDetails = useAppStore((state) => state.requirementDetails)
  const loadProjectRequirements = useAppStore((state) => state.loadProjectRequirements)
  const openRequirement = useAppStore((state) => state.openRequirement)
  const dispatchRequirement = useAppStore((state) => state.dispatchRequirement)

  const [filter, setFilter] = useState<RequirementFilter>('open')
  const [openId, setOpenId] = useState<string | null>(null)
  const anchorRef = useRef<HTMLElement | null>(null)

  const openCount = useMemo(() => summaries.filter((item) => isOpenRequirementStatus(item.status)).length, [summaries])
  const visible = useMemo(() => (filter === 'open' ? summaries.filter((item) => isOpenRequirementStatus(item.status)) : summaries), [filter, summaries])
  const activeRequirement = openId ? (requirementDetails[`${projectId}:${openId}`] ?? null) : null
  const activeSummary = openId ? (summaries.find((item) => item.id === openId) ?? null) : null

  const handleOpenDetail = useCallback(
    (id: string, element: HTMLButtonElement) => {
      anchorRef.current = element
      setOpenId((prev) => (prev === id ? null : id))
      void openRequirement(projectId, id)
    },
    [openRequirement, projectId],
  )

  const handleDispatch = useCallback(
    async (item: RequirementSummary) => {
      if (dispatchBlockedHint || !isDispatchableStatus(item.status)) return
      const result = await dispatchRequirement({
        projectId,
        id: item.id,
        agent: REQUIREMENT_LOCAL_AGENT_ID,
        via: 'local-agent',
        threadId: selectedThreadId ?? undefined,
        modelId: modelId || undefined,
      })
      if (!result) {
        toast.error(t('localAgent.requirements.dispatchFailed'))
        return
      }
      if (!result.ok) {
        toast.error(t('localAgent.requirements.dispatchFailed'), { description: result.error ?? undefined })
        return
      }
      toast.success(t('localAgent.requirements.dispatchOk'), { description: selectedThreadId ? t('localAgent.requirements.dispatchToCurrent') : t('localAgent.requirements.dispatchToNew') })
      setOpenId(null)
      if (result.threadId) onOpenThread(result.threadId)
    },
    [dispatchBlockedHint, dispatchRequirement, modelId, onOpenThread, projectId, selectedThreadId, t],
  )

  const handleCopyPrompt = useCallback(
    async (id: string) => {
      try {
        const prompt = await window.electronAPI.previewRequirementPrompt(projectId, id)
        await navigator.clipboard.writeText(prompt)
        toast.success(t('requirement.action.copyPrompt'))
      } catch {
        toast.error(t('localAgent.requirements.copyFailed'))
      }
    },
    [projectId, t],
  )

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-3">
        <ListChecks className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />
        <span className="min-w-0 truncate text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.requirements.title')}</span>
        <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{openCount}</span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <IconAction label={t('requirement.action.refresh')} icon={<RefreshCw className="h-3.5 w-3.5" />} spinning={listStatus === 'loading'} onClick={() => void loadProjectRequirements(projectId)} />
          <IconAction label={t('localAgent.requirements.openPage')} icon={<ExternalLink className="h-3.5 w-3.5" />} onClick={() => onOpenPage()} />
        </div>
      </div>

      <div className="px-3 pb-2">
        <div className="quiet-control inline-flex items-center gap-0.5 rounded-full p-0.5" role="tablist" aria-label={t('localAgent.requirements.filterLabel')}>
          {(['open', 'all'] as const).map((value) => {
            const active = filter === value
            const count = value === 'open' ? openCount : summaries.length
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setFilter(value)
                  setOpenId(null)
                }}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] transition-colors ${active ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
              >
                {t(value === 'open' ? 'localAgent.requirements.filterOpen' : 'localAgent.requirements.filterAll')}
                <span className={`tabular-nums ${active ? 'text-white/75' : 'opacity-60'}`}>{count}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-3">
        {listStatus !== 'ready' && summaries.length === 0 && <p className="px-2 py-6 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>}
        {listStatus === 'ready' && visible.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-5 text-center">
            <FileText className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
            <p className="text-xs text-[color:var(--color-foreground)]">{filter === 'open' ? t('localAgent.requirements.empty') : t('localAgent.requirements.emptyAll')}</p>
            <p className="text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('localAgent.requirements.emptyHint')}</p>
          </div>
        )}

        {visible.map((item) => {
          const active = item.id === openId
          const dispatchable = isDispatchableStatus(item.status)
          const disabled = Boolean(dispatchBlockedHint) || busyId === item.id || !dispatchable
          const hint = dispatchBlockedHint ?? (dispatchable ? (selectedThreadId ? t('localAgent.requirements.dispatch') : t('localAgent.requirements.dispatchNew')) : t('localAgent.requirements.alreadyDispatched'))
          const dispatchLabel = agentLabel(item.dispatchAgent, t('requirement.dispatch.localAgent'))
          return (
            <div
              key={item.id}
              className={`flex items-start gap-1.5 rounded-[14px] border px-2 py-1.5 transition-colors ${active ? 'border-[color:var(--color-primary)]/45 bg-[color:var(--color-accent)]/45' : 'border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/55 hover:bg-[color:var(--color-accent)]/35'}`}
            >
              <button type="button" onClick={(event) => handleOpenDetail(item.id, event.currentTarget)} className="min-w-0 flex-1 text-left">
                <div className="flex items-start gap-1.5">
                  <span className={`mt-[5px] h-2 w-2 shrink-0 rounded-full ${requirementStatusDotClass(item.status)}`} />
                  <span className="min-w-0 flex-1 text-xs font-medium leading-snug text-[color:var(--color-foreground)]">{item.title}</span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-3.5 text-[10px] leading-tight text-[color:var(--color-muted-foreground)]">
                  <span>{requirementStatusLabel(item.status, t)}</span>
                  <span>· {requirementScheduleLabel(item.scheduledAt, t)}</span>
                  {item.priority !== 'normal' && <span>· {requirementPriorityLabel(item.priority, t)}</span>}
                  {dispatchLabel && <span className="max-w-[120px] truncate">· {dispatchLabel}</span>}
                  {item.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="max-w-[72px] truncate rounded-full border border-[color:var(--color-border)]/60 px-1">
                      {tag}
                    </span>
                  ))}
                </div>
              </button>
              {item.status !== 'done' && item.status !== 'dropped' && (
                <Tooltip content={hint} delayMs={ROW_ACTION_TIP_DELAY_MS}>
                  <button
                    type="button"
                    aria-label={hint}
                    disabled={disabled}
                    onClick={() => void handleDispatch(item)}
                    className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <Send className="h-3 w-3" />
                  </button>
                </Tooltip>
              )}
            </div>
          )
        })}
      </div>

      <ToolbarPopover open={openId !== null} onClose={() => setOpenId(null)} anchorRef={anchorRef} width={440} maxHeight={580} placement="left-top">
        {activeSummary ? (
          <RequirementRailCard
            summary={activeSummary}
            requirement={activeRequirement}
            projectPath={projectPath}
            busy={busyId === activeSummary.id}
            dispatchBlockedHint={dispatchBlockedHint}
            selectedThreadId={selectedThreadId}
            formatDateTime={formatDateTime}
            t={t}
            onDispatch={() => void handleDispatch(activeSummary)}
            onCopyPrompt={() => void handleCopyPrompt(activeSummary.id)}
            onOpenPage={() => onOpenPage(activeSummary.id)}
            onOpenThread={(threadId, targetProjectId) => {
              setOpenId(null)
              onOpenThread(threadId, targetProjectId)
            }}
            onClose={() => setOpenId(null)}
          />
        ) : (
          <div className="flex h-40 items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
        )}
      </ToolbarPopover>
    </section>
  )
}

type RequirementRailCardProps = {
  summary: RequirementSummary
  requirement: Requirement | null
  projectPath: string
  busy: boolean
  dispatchBlockedHint: string | null
  selectedThreadId: string | null
  formatDateTime: (value: number) => string
  t: (key: string, values?: InterpolationValues) => string
  onDispatch: () => void
  onCopyPrompt: () => void
  onOpenPage: () => void
  onOpenThread: (threadId: string, targetProjectId?: string) => void
  onClose: () => void
}

/** 侧向悬浮卡片：正文 + 派发/复制/跳需求页；绑定会话（内置 Agent）可以直接跳回。 */
function RequirementRailCard({ summary, requirement, projectPath, busy, dispatchBlockedHint, selectedThreadId, formatDateTime, t, onDispatch, onCopyPrompt, onOpenPage, onOpenThread, onClose }: RequirementRailCardProps) {
  const effectiveTheme = useEffectiveTheme()
  const previewRootRef = useRef<HTMLDivElement | null>(null)
  const activeRelativePath = `${REQUIREMENT_BODY_DIRECTORY}/${summary.id}.md`
  const markdownComponents = useMemo(
    () =>
      createMarkdownComponents({
        projectPath,
        activeRelativePath,
        themeMode: effectiveTheme,
        enableMarkdownSyntaxHighlight: true,
        onProjectFileLinkClick: (relativePath, rootRelativeFallback) => {
          void resolveMarkdownLinkTargetWithRootFallback(projectPath, relativePath, rootRelativeFallback).then((target) => {
            if (target.kind === 'file') void window.electronAPI.openProjectFilePath(projectPath, target.relativePath)
          })
        },
      }),
    [activeRelativePath, effectiveTheme, projectPath],
  )
  const dispatchable = isDispatchableStatus(summary.status)
  const showDispatch = summary.status !== 'done' && summary.status !== 'dropped'
  const boundThreadId = requirement?.dispatch?.threadId ?? null
  const dispatchDisabled = busy || Boolean(dispatchBlockedHint) || !dispatchable
  const dispatchHint = dispatchBlockedHint ?? (dispatchable ? undefined : t('localAgent.requirements.alreadyDispatched'))
  const dispatchRecord = requirement?.dispatch ?? null
  const dispatchAgent = agentLabel(dispatchRecord?.agent ?? summary.dispatchAgent, t('requirement.dispatch.localAgent'))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start gap-2 px-4 pb-2 pt-3.5">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold leading-snug text-[color:var(--color-foreground)]">{summary.title}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[color:var(--color-muted-foreground)]">
            <span className={`rounded-full px-2 py-px ${requirementStatusClasses(summary.status)}`}>{requirementStatusLabel(summary.status, t)}</span>
            <span>{requirementScheduleLabel(summary.scheduledAt, t)}</span>
            <span>· {requirementPriorityLabel(summary.priority, t)}</span>
            {summary.tags.map((tag) => (
              <span key={tag} className="rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px">
                {tag}
              </span>
            ))}
            <span>· {t('requirement.detail.updatedAt', { time: formatDateTime(summary.updatedAt) })}</span>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label={t('common.close')} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div ref={previewRootRef} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {dispatchRecord && (
          <div className="mb-2 rounded-xl bg-[color:var(--color-background-sunken)]/60 px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">
            <p>
              {t('requirement.detail.dispatchSection')}：{dispatchAgent} · {formatDateTime(dispatchRecord.dispatchedAt)} · {t(`requirement.dispatch.mechanism.${dispatchRecord.mechanism}`)}
            </p>
            {boundThreadId && (
              <button type="button" onClick={() => onOpenThread(boundThreadId, dispatchRecord?.targetProjectId)} className="mt-1 inline-flex items-center gap-1 text-[color:var(--color-primary)] hover:underline">
                {t('localAgent.requirements.openBoundSession')}
              </button>
            )}
          </div>
        )}
        {requirement ? (
          requirement.contentMd ? (
            <div className="requirements-markdown-body rounded-xl border border-[color:var(--color-border)]/60 bg-[color:var(--color-background-sunken)]/45 px-3 py-2">
              <article className="code-markdown-content">
                <MarkdownPreviewSurface content={requirement.contentMd} components={markdownComponents} previewRootRef={previewRootRef} />
              </article>
            </div>
          ) : (
            <p className="rounded-xl bg-[color:var(--color-background-sunken)]/45 px-3 py-3 text-xs text-[color:var(--color-muted-foreground)]">{t('requirement.detail.bodyEmpty')}</p>
          )
        ) : (
          <p className="px-1 py-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
        )}
      </div>

      <div className="shrink-0 border-t border-[color:var(--color-border)]/60 px-4 py-2.5">
        {showDispatch && dispatchBlockedHint && <p className="mb-2 text-[11px] leading-relaxed text-[color:var(--color-warning)]">{dispatchBlockedHint}</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          {showDispatch && (
            <button
              type="button"
              onClick={onDispatch}
              disabled={dispatchDisabled}
              title={dispatchHint}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
              {selectedThreadId ? t('localAgent.requirements.dispatch') : t('localAgent.requirements.dispatchNew')}
            </button>
          )}
          <button type="button" onClick={onCopyPrompt} disabled={busy} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-50">
            <ClipboardCopy className="h-3.5 w-3.5" />
            {t('requirement.action.copyPrompt')}
          </button>
          <button type="button" onClick={onOpenPage} className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]">
            {t('localAgent.requirements.openInPage')}
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      </div>
    </div>
  )
}
