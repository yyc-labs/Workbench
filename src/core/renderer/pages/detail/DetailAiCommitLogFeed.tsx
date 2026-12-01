import { Check, CheckCircle2, ChevronRight, Circle, ClipboardCheck, Copy, Loader2, Sparkles, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from '../code/code.clipboard'
import type { AiCommitLogEntry } from './detail.aiCommitPanel.types'
import { formatCandidateMessage, parseAiCommitMessageCandidates } from './detail.aiCommitRescue'
import { groupAiFlowLogLines, stripAnsi } from './detail.aiFlow'
import { formatLogTime, getOperationLabel, getOperationStatusText } from './detail.gitOperations'
import type { AiCommitStatus, AiStepStatus } from './detail.types'
import { getGitWorkflowOperationDefinition } from './gitWorkflow.operations'
import type { GitWorkflowRunState, PersistedGitWorkflowGraph } from './gitWorkflow.types'

type Translator = ReturnType<typeof useI18n>['t']

export const AI_COMMIT_STATUS_TEXT_CLASS: Record<AiCommitStatus, string> = {
  idle: 'text-[color:var(--color-muted-foreground)]',
  running: 'text-[color:var(--color-warning)]',
  success: 'text-[color:var(--color-success)]',
  error: 'text-[color:var(--color-destructive)]',
}

export function AiStepStatusIcon({ status }: { status: AiStepStatus }) {
  const iconClassName = 'h-3.5 w-3.5 shrink-0'
  if (status === 'success') return <CheckCircle2 className={`${iconClassName} text-[color:var(--color-success)]`} strokeWidth={1.8} />
  if (status === 'running') return <Loader2 className={`${iconClassName} animate-spin text-[color:var(--color-warning)]`} strokeWidth={1.8} />
  if (status === 'error') return <XCircle className={`${iconClassName} text-[color:var(--color-destructive)]`} strokeWidth={1.8} />
  return <Circle className={`${iconClassName} text-[color:var(--color-muted-foreground)]/40`} strokeWidth={1.8} />
}

function toAiStepStatus(status: AiCommitStatus): AiStepStatus {
  return status === 'running' || status === 'success' || status === 'error' ? status : 'pending'
}

function getAiStepStatusText(status: AiStepStatus, t: Translator): string {
  if (status === 'running') return t('detail.middlePanelAiStepRunning')
  if (status === 'success') return t('detail.middlePanelAiStepSuccess')
  if (status === 'error') return t('detail.middlePanelAiStepError')
  return t('detail.middlePanelAiStepPending')
}

function getWorkflowRunStatusText(status: GitWorkflowRunState['status'], t: Translator): string {
  if (status === 'running') return t('detail.gitWorkflowRunRunning')
  if (status === 'validating') return t('detail.gitWorkflowRunValidating')
  if (status === 'waiting-for-input') return t('detail.gitWorkflowRunWaitingInput')
  if (status === 'waiting-for-confirmation') return t('detail.gitWorkflowRunWaitingConfirmation')
  if (status === 'paused') return t('detail.gitWorkflowRunPaused')
  if (status === 'completed') return t('detail.gitWorkflowRunCompleted')
  if (status === 'failed') return t('detail.gitWorkflowRunFailed')
  return t('detail.gitWorkflowRunIdle')
}

function getWorkflowNodeStatusText(status: GitWorkflowRunState['nodeStates'][string]['status'], noOp: boolean | undefined, t: Translator): string {
  if (status === 'running') return t('detail.gitWorkflowStateRunning')
  if (status === 'succeeded') return noOp ? t('detail.gitWorkflowStateNoOp') : t('detail.gitWorkflowStateSucceeded')
  if (status === 'failed') return t('detail.gitWorkflowStateFailed')
  if (status === 'cancelled') return t('detail.gitWorkflowStateCancelled')
  return t('detail.gitWorkflowStateIdle')
}

function toWorkflowRunStepStatus(status: GitWorkflowRunState['status']): AiStepStatus {
  if (status === 'running' || status === 'validating' || status === 'waiting-for-input' || status === 'waiting-for-confirmation') return 'running'
  if (status === 'completed') return 'success'
  if (status === 'failed' || status === 'paused') return 'error'
  return 'pending'
}

function buildWorkflowFlowSteps(graph: PersistedGitWorkflowGraph, t: Translator): { nodeId: string; label: string; labelKey: string }[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node] as const))
  const steps: { nodeId: string; label: string; labelKey: string }[] = []
  const visited = new Set<string>()
  const toStep = (node: NonNullable<ReturnType<typeof nodeById.get>>) => ({
    nodeId: node.id,
    label: node.data.label || '',
    labelKey: getGitWorkflowOperationDefinition(node.data.operation).labelKey,
  })

  let currentId = graph.entryNodeId
  while (currentId && nodeById.has(currentId) && !visited.has(currentId)) {
    visited.add(currentId)
    const node = nodeById.get(currentId)
    if (!node) break
    steps.push(toStep(node))
    currentId = graph.edges.find((edge) => edge.source === currentId && edge.type === 'success')?.target ?? ''
  }

  for (const node of graph.nodes) {
    if (visited.has(node.id)) continue
    visited.add(node.id)
    steps.push(toStep(node))
  }

  return steps
}

function EntryHeader({ iconStatus, title, statusText, time, open, onClick }: { iconStatus: AiStepStatus; title: string; statusText: string; time: string; open: boolean; onClick: () => void }) {
  return (
    <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-[color:var(--color-accent)]/60" aria-expanded={open} onClick={onClick}>
      <AiStepStatusIcon status={iconStatus} />
      <span className="shrink-0 text-[12.5px] font-medium text-[color:var(--color-foreground)]">{title}</span>
      <span className="shrink-0 text-[11.5px] text-[color:var(--color-muted-foreground)]/80">{statusText}</span>
      <span className="shrink-0 text-[11px] text-[color:var(--color-muted-foreground)]/60">{time}</span>
      <ChevronRight className={`ml-auto h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]/70 transition-transform ${open ? 'rotate-90' : ''}`} strokeWidth={1.8} />
    </button>
  )
}

function RescueCandidateRow({ candidate, index, onUse, t }: { candidate: ReturnType<typeof parseAiCommitMessageCandidates>[number]; index: number; onUse: (message: string) => void; t: Translator }) {
  const message = formatCandidateMessage(candidate)
  const [copied, setCopied] = useState(false)
  return (
    <li className="flex min-w-0 items-start gap-2 rounded-[12px] bg-[color:var(--color-card)]/70 px-2.5 py-2">
      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[10.5px] font-semibold text-[color:var(--color-primary)]">{index + 1}</span>
      <div className="min-w-0 flex-1">
        {candidate.batchLabel && <p className="mb-0.5 truncate font-mono text-[10.5px] text-[color:var(--color-muted-foreground)]/80">{candidate.batchLabel}</p>}
        <p className="truncate text-[12.5px] font-medium text-[color:var(--color-foreground)]" title={candidate.title}>
          {candidate.title}
        </p>
        {candidate.bullets.length > 0 && <p className="mt-0.5 line-clamp-2 whitespace-pre-line text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{candidate.bullets.join('\n')}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)] px-2 py-0.5 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
          title={t('detail.middlePanelRescueUseHint')}
          onClick={() => onUse(message)}
        >
          <ClipboardCheck className="h-3 w-3" />
          {t('detail.middlePanelRescueUse')}
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          title={t('detail.middlePanelRescueCopyMessage')}
          onClick={() => {
            void copyTextToClipboard(message).then((ok) => {
              if (!ok) return
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1400)
            })
          }}
        >
          {copied ? <Check className="h-3 w-3 text-[color:var(--color-success)]" /> : <Copy className="h-3 w-3" />}
          {copied ? t('detail.middlePanelCopyErrorsCopied') : t('detail.middlePanelRescueCopyMessage')}
        </button>
      </div>
    </li>
  )
}

/** 失败条目下的接管卡：摊开解析出的提交信息候选，用户可选一条填入提交弹窗，或复制原文/报错/提示词。 */
function AiCommitRescueCard({ entry, onUseMessage, onCopyPrompt, t }: { entry: Extract<AiCommitLogEntry, { kind: 'ai-commit' }>; onUseMessage: (message: string) => void; onCopyPrompt?: () => Promise<boolean>; t: Translator }) {
  const candidates = parseAiCommitMessageCandidates(entry.rawText)
  const [promptCopied, setPromptCopied] = useState(false)
  const [rawCopied, setRawCopied] = useState(false)
  return (
    <div className="mb-1 ml-1 rounded-[14px] border border-[color:var(--color-warning)]/30 bg-[color:var(--color-background-sunken)]/55 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">
          <Sparkles className="h-3 w-3 shrink-0 text-[color:var(--color-warning)]" />
          {candidates.length > 0 ? t('detail.middlePanelRescueTitle') : t('detail.middlePanelRescueTitleEmpty')}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {onCopyPrompt && (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              title={t('detail.commitCopyPromptHint')}
              onClick={() => {
                void onCopyPrompt().then((ok) => {
                  if (!ok) return
                  setPromptCopied(true)
                  window.setTimeout(() => setPromptCopied(false), 1400)
                })
              }}
            >
              {promptCopied ? <Check className="h-3 w-3 text-[color:var(--color-success)]" /> : <Copy className="h-3 w-3" />}
              {t(promptCopied ? 'detail.commitCopyPromptDone' : 'detail.commitCopyPrompt')}
            </button>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            title={t('detail.middlePanelRescueCopyRaw')}
            onClick={() => {
              void copyTextToClipboard(entry.rawText).then((ok) => {
                if (!ok) return
                setRawCopied(true)
                window.setTimeout(() => setRawCopied(false), 1400)
              })
            }}
          >
            {rawCopied ? <Check className="h-3 w-3 text-[color:var(--color-success)]" /> : <Copy className="h-3 w-3" />}
            {rawCopied ? t('detail.middlePanelCopyErrorsCopied') : t('detail.middlePanelRescueCopyRaw')}
          </button>
        </div>
      </div>
      {candidates.length > 0 ? (
        <ul className="mt-1.5 space-y-1.5">
          {candidates.map((candidate, index) => (
            <RescueCandidateRow key={candidate.id} candidate={candidate} index={index} onUse={onUseMessage} t={t} />
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('detail.middlePanelRescueEmptyHint')}</p>
      )}
    </div>
  )
}

export function DetailAiCommitLogFeed({ entries, onUseCommitMessage, onCopyCommitPrompt }: { entries: AiCommitLogEntry[]; onUseCommitMessage?: (message: string) => void; onCopyCommitPrompt?: () => Promise<boolean> }) {
  const { t } = useI18n()
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)

  useEffect(() => {
    const element = scrollRef.current
    if (element && stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [entries])

  const handleScroll = () => {
    const element = scrollRef.current
    if (!element) return
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32
  }

  const toggle = (key: string, fallback: boolean) => {
    setOverrides((prev) => ({ ...prev, [key]: !(prev[key] ?? fallback) }))
  }

  if (entries.length === 0) {
    return <div className="flex min-h-0 flex-1 items-center justify-center px-3 py-8 text-center text-[12.5px] text-[color:var(--color-muted-foreground)]">{t('detail.middlePanelNoLog')}</div>
  }

  return (
    <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-auto px-3 py-2">
      <ol className="space-y-2">
        {entries.map((entry) => {
          if (entry.kind === 'ai-commit') {
            const open = overrides[entry.id] ?? true
            const stepLogLines = groupAiFlowLogLines(entry.rawText)
            const runningKey = entry.steps.find((step) => step.status === 'running')?.key
            return (
              <li key={entry.id} className="min-w-0">
                <EntryHeader iconStatus={toAiStepStatus(entry.status)} title={t('detail.middlePanelLogAiEntry')} statusText={getAiStepStatusText(toAiStepStatus(entry.status), t)} time={formatLogTime(entry.startedAt)} open={open} onClick={() => toggle(entry.id, true)} />
                {open && (
                  <ul className="mt-0.5 space-y-0.5 pl-1">
                    {entry.steps.map((step) => {
                      const lines = stepLogLines[step.key] ?? []
                      const canExpand = lines.length > 0
                      const stepKey = `${entry.id}:${step.key}`
                      const stepOpen = canExpand && (overrides[stepKey] ?? (entry.status === 'running' && step.key === runningKey))
                      return (
                        <li key={step.key} className="min-w-0">
                          <button
                            type="button"
                            className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-left text-[12.5px] leading-[21px] transition-colors enabled:hover:bg-[color:var(--color-accent)]/60"
                            disabled={!canExpand}
                            aria-expanded={canExpand ? stepOpen : undefined}
                            title={canExpand ? step.detail || step.label : step.label}
                            onClick={() => {
                              if (!canExpand) return
                              toggle(stepKey, entry.status === 'running' && step.key === runningKey)
                            }}
                          >
                            <AiStepStatusIcon status={step.status} />
                            <span className={`shrink-0 font-medium ${step.status === 'pending' ? 'text-[color:var(--color-muted-foreground)]' : 'text-[color:var(--color-foreground)]'}`}>{step.label}</span>
                            <span className="shrink-0 text-[color:var(--color-muted-foreground)]/80">{getAiStepStatusText(step.status, t)}</span>
                            {!stepOpen && step.detail && (
                              <>
                                <span className="shrink-0 text-[color:var(--color-muted-foreground)]/50">·</span>
                                <span className="min-w-0 truncate text-[color:var(--color-muted-foreground)]">{step.detail}</span>
                              </>
                            )}
                            {canExpand && <ChevronRight className={`ml-auto h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]/70 transition-transform ${stepOpen ? 'rotate-90' : ''}`} strokeWidth={1.8} />}
                          </button>
                          {stepOpen && <pre className="mb-1 ml-1 whitespace-pre-wrap break-words border-l-2 border-[color:var(--color-border)] pl-2.5 font-mono text-[11.5px] leading-[19px] text-[color:var(--color-muted-foreground)]">{lines.join('\n')}</pre>}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {entry.status === 'error' && (
                  <div className={open ? 'mt-1.5' : undefined}>
                    {open && onUseCommitMessage && <AiCommitRescueCard entry={entry} onUseMessage={onUseCommitMessage} onCopyPrompt={onCopyCommitPrompt} t={t} />}
                    {!open && (
                      <button type="button" className="ml-1 mt-0.5 inline-flex items-center gap-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => toggle(entry.id, true)}>
                        {t('detail.middlePanelRescueCollapsedEntry')}
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          }

          if (entry.kind === 'workflow') {
            const open = overrides[entry.id] ?? true
            const flowSteps = buildWorkflowFlowSteps(entry.graph, t)
            return (
              <li key={entry.id} className="min-w-0">
                <EntryHeader iconStatus={toWorkflowRunStepStatus(entry.status)} title={t('detail.middlePanelLogWorkflowEntry')} statusText={getWorkflowRunStatusText(entry.status, t)} time={formatLogTime(entry.startedAt)} open={open} onClick={() => toggle(entry.id, true)} />
                {open && (
                  <ul className="mt-0.5 space-y-0.5 pl-1">
                    {flowSteps.map((flowStep) => {
                      const nodeState = entry.runState.nodeStates[flowStep.nodeId]
                      const status = nodeState?.status ?? 'idle'
                      return (
                        <li key={flowStep.nodeId} className="flex min-w-0 items-center gap-2 px-1 text-[12.5px] leading-[21px]">
                          <AiStepStatusIcon status={status === 'succeeded' ? 'success' : status === 'running' ? 'running' : status === 'failed' ? 'error' : 'pending'} />
                          <span className={`shrink-0 font-medium ${status === 'idle' ? 'text-[color:var(--color-muted-foreground)]' : 'text-[color:var(--color-foreground)]'}`}>{flowStep.label || t(flowStep.labelKey as never)}</span>
                          <span className="shrink-0 text-[color:var(--color-muted-foreground)]/80">{getWorkflowNodeStatusText(status, nodeState?.noOp, t)}</span>
                          {status === 'failed' && nodeState?.reason && (
                            <span className="min-w-0 truncate text-[color:var(--color-destructive)]" title={nodeState.reason}>
                              {stripAnsi(nodeState.reason)}
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </li>
            )
          }

          const open = overrides[entry.id] ?? true
          const result = entry.result
          return (
            <li key={entry.id} className="min-w-0">
              <EntryHeader
                iconStatus={result.ok ? 'success' : result.skipped ? 'pending' : 'error'}
                title={`${t('detail.middlePanelLogGitEntry')} · ${getOperationLabel(result.operation)}`}
                statusText={getOperationStatusText(result)}
                time={formatLogTime(result.checkedAt)}
                open={open}
                onClick={() => toggle(entry.id, true)}
              />
              {open && (
                <div className="mb-1 ml-1 border-l-2 border-[color:var(--color-border)] pl-2.5">
                  {result.command && <p className="whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[19px] text-[color:var(--color-muted-foreground)]">{stripAnsi(result.command)}</p>}
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[19px] text-[color:var(--color-muted-foreground)]">{stripAnsi(result.output)}</pre>
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
