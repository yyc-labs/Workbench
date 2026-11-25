import { CheckCircle2, ChevronRight, Circle, GitBranch, GitCommitHorizontal, History, Loader2, Workflow, XCircle } from 'lucide-react'
import { type Dispatch, type SetStateAction, useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import type { AiCommitPreflightItem, MiddlePanelMode } from './detail.aiCommitPanel.types'
import { groupAiFlowLogLines } from './detail.aiFlow'
import { type CommitHistoryDisplayItem, CommitHistoryItem } from './detail.commitHistory'
import { formatLogTime, getOperationLabel, getOperationStatusClass, getOperationStatusText } from './detail.gitOperations'
import type { AiCommitStatus, AiFlowNode, AiStepStatus, GitOperationResult } from './detail.types'
import { getGitWorkflowOperationDefinition } from './gitWorkflow.operations'
import type { GitWorkflowRunState, PersistedGitWorkflowGraph } from './gitWorkflow.types'

type DetailAiCommitMiddlePanelProps = {
  activeCommitHash: string | null
  aiCommitBlockedReason?: string | null
  aiCommitStatus: AiCommitStatus
  aiCommitStatusText?: string
  aiCommitUndoError?: string | null
  aiCommitUndoGraceActive?: boolean
  aiCommitUndoGraceRemainingSeconds?: number
  aiRawText: string
  commitHistoryItems: CommitHistoryDisplayItem[]
  flowNodes?: AiFlowNode[]
  middlePanelMode: MiddlePanelMode
  onSetMiddlePanelMode: (mode: MiddlePanelMode) => void
  operationLogs: GitOperationResult[]
  preflightItems?: AiCommitPreflightItem[]
  setActiveCommitHash: Dispatch<SetStateAction<string | null>>
  showCommitHistoryLoading: boolean
  workflowView?: {
    graph: PersistedGitWorkflowGraph
    runState: GitWorkflowRunState
  }
}

function getAiStepStatusText(status: AiStepStatus, t: ReturnType<typeof useI18n>['t']): string {
  if (status === 'running') return t('detail.middlePanelAiStepRunning')
  if (status === 'success') return t('detail.middlePanelAiStepSuccess')
  if (status === 'error') return t('detail.middlePanelAiStepError')
  return t('detail.middlePanelAiStepPending')
}

function AiStepStatusIcon({ status }: { status: AiStepStatus }) {
  const iconClassName = 'h-3.5 w-3.5 shrink-0'
  if (status === 'success') return <CheckCircle2 className={`${iconClassName} text-[color:var(--color-success)]`} strokeWidth={1.8} />
  if (status === 'running') return <Loader2 className={`${iconClassName} animate-spin text-[color:var(--color-warning)]`} strokeWidth={1.8} />
  if (status === 'error') return <XCircle className={`${iconClassName} text-[color:var(--color-destructive)]`} strokeWidth={1.8} />
  return <Circle className={`${iconClassName} text-[color:var(--color-muted-foreground)]/40`} strokeWidth={1.8} />
}

const AI_COMMIT_STATUS_TEXT_CLASS: Record<AiCommitStatus, string> = {
  idle: 'text-[color:var(--color-muted-foreground)]',
  running: 'text-[color:var(--color-warning)]',
  success: 'text-[color:var(--color-success)]',
  error: 'text-[color:var(--color-destructive)]',
}

const PREFLIGHT_TEXT_CLASS_BY_TONE: Record<AiCommitPreflightItem['tone'], string> = {
  success: 'text-[color:var(--color-success)]',
  warning: 'text-[color:var(--color-warning)]',
  danger: 'text-[color:var(--color-destructive)]',
  neutral: 'text-[color:var(--color-muted-foreground)]',
}

type WorkflowFlowStep = {
  nodeId: string
  label: string
  labelKey: string
  failureTarget?: {
    label: string
    labelKey: string
  }
}

function getWorkflowRunStatusText(status: GitWorkflowRunState['status'], t: ReturnType<typeof useI18n>['t']): string {
  if (status === 'running') return t('detail.gitWorkflowRunRunning')
  if (status === 'validating') return t('detail.gitWorkflowRunValidating')
  if (status === 'waiting-for-input') return t('detail.gitWorkflowRunWaitingInput')
  if (status === 'waiting-for-confirmation') return t('detail.gitWorkflowRunWaitingConfirmation')
  if (status === 'paused') return t('detail.gitWorkflowRunPaused')
  if (status === 'completed') return t('detail.gitWorkflowRunCompleted')
  if (status === 'failed') return t('detail.gitWorkflowRunFailed')
  return t('detail.gitWorkflowRunIdle')
}

function getWorkflowNodeStatusText(status: GitWorkflowRunState['nodeStates'][string]['status'], noOp: boolean | undefined, t: ReturnType<typeof useI18n>['t']): string {
  if (status === 'running') return t('detail.gitWorkflowStateRunning')
  if (status === 'succeeded') return noOp ? t('detail.gitWorkflowStateNoOp') : t('detail.gitWorkflowStateSucceeded')
  if (status === 'failed') return t('detail.gitWorkflowStateFailed')
  if (status === 'cancelled') return t('detail.gitWorkflowStateCancelled')
  return t('detail.gitWorkflowStateIdle')
}

function buildWorkflowFlowSteps(graph: PersistedGitWorkflowGraph, t: ReturnType<typeof useI18n>['t']): WorkflowFlowStep[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node] as const))
  const failureEdgeBySource = new Map(graph.edges.filter((edge) => edge.type === 'failure').map((edge) => [edge.source, edge] as const))
  const steps: WorkflowFlowStep[] = []
  const visited = new Set<string>()
  const toStep = (node: NonNullable<ReturnType<typeof nodeById.get>>): WorkflowFlowStep => {
    const definition = getGitWorkflowOperationDefinition(node.data.operation)
    const failureEdge = failureEdgeBySource.get(node.id)
    const failureTarget = failureEdge ? nodeById.get(failureEdge.target) : undefined
    return {
      nodeId: node.id,
      label: node.data.label || '',
      labelKey: definition.labelKey,
      failureTarget: failureTarget
        ? {
            label: failureTarget.data.label || '',
            labelKey: getGitWorkflowOperationDefinition(failureTarget.data.operation).labelKey,
          }
        : undefined,
    }
  }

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

function MiddlePanelLoadingState() {
  return (
    <div className="git-panel-loading-surface min-h-0 flex-1 space-y-2 overflow-hidden pr-1">
      <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] px-3 py-2.5">
        <div className="git-panel-skeleton h-4 w-[76%] rounded-md" />
        <div className="mt-2 flex items-center gap-2">
          <div className="git-panel-skeleton h-5 w-20 rounded-full" />
          <div className="git-panel-skeleton h-5 w-14 rounded-full" />
          <div className="git-panel-skeleton h-4 w-24 rounded-md" />
        </div>
      </div>
      <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] px-3 py-2.5">
        <div className="git-panel-skeleton h-4 w-[62%] rounded-md" />
        <div className="mt-2 flex items-center gap-2">
          <div className="git-panel-skeleton h-5 w-20 rounded-full" />
          <div className="git-panel-skeleton h-5 w-14 rounded-full" />
          <div className="git-panel-skeleton h-4 w-24 rounded-md" />
        </div>
      </div>
      <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] px-3 py-2.5">
        <div className="git-panel-skeleton h-4 w-[70%] rounded-md" />
        <div className="mt-2 flex items-center gap-2">
          <div className="git-panel-skeleton h-5 w-20 rounded-full" />
          <div className="git-panel-skeleton h-5 w-14 rounded-full" />
          <div className="git-panel-skeleton h-4 w-24 rounded-md" />
        </div>
      </div>
    </div>
  )
}

function EmptyMiddlePanel({ text }: { text: string }) {
  return <p className="flex min-h-0 flex-1 items-center justify-center rounded-[16px] border border-dashed border-[color:var(--color-border)] px-3 py-5 text-center text-xs text-[color:var(--color-muted-foreground)]">{text}</p>
}

export function DetailAiCommitMiddlePanel({
  activeCommitHash,
  aiCommitBlockedReason,
  aiCommitStatus,
  aiCommitStatusText,
  aiCommitUndoError,
  aiCommitUndoGraceActive = false,
  aiCommitUndoGraceRemainingSeconds = 0,
  aiRawText,
  commitHistoryItems,
  flowNodes = [],
  middlePanelMode,
  onSetMiddlePanelMode,
  operationLogs,
  preflightItems = [],
  setActiveCommitHash,
  showCommitHistoryLoading,
  workflowView,
}: DetailAiCommitMiddlePanelProps) {
  const { t } = useI18n()
  const [stepLogOverrides, setStepLogOverrides] = useState<Record<string, boolean>>({})
  const stepLogLines = useMemo(() => groupAiFlowLogLines(aiRawText), [aiRawText])
  const middlePanelMeta =
    middlePanelMode === 'history'
      ? {
          title: t('detail.middlePanelHistoryTitle'),
          description: t('detail.middlePanelHistoryDescription'),
          icon: History,
        }
      : middlePanelMode === 'ai-log'
        ? {
            title: t('detail.middlePanelAiLogTitle'),
            description: t('detail.middlePanelAiLogDescription'),
            icon: GitCommitHorizontal,
          }
        : middlePanelMode === 'workflow'
          ? {
              title: t('detail.middlePanelWorkflowTitle'),
              description: t('detail.middlePanelWorkflowDescription'),
              icon: Workflow,
            }
          : {
              title: t('detail.middlePanelGitLogTitle'),
              description: t('detail.middlePanelGitLogDescription'),
              icon: GitBranch,
            }
  const MiddlePanelIcon = middlePanelMeta.icon
  const hasAiLogContent = aiRawText.trim().length > 0 || flowNodes.some((node) => node.data.status !== 'pending')

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-4" style={{ contain: 'layout paint', isolation: 'isolate' }}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="inline-flex min-w-0 items-center gap-2">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
            <MiddlePanelIcon className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <p className="text-base font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{middlePanelMeta.title}</p>
            <p className="text-xs text-[color:var(--color-muted-foreground)]">{middlePanelMeta.description}</p>
          </div>
        </div>
        <div className="quiet-control flex shrink-0 items-center gap-1 rounded-full border-0 p-1">
          <button
            type="button"
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${middlePanelMode === 'history' ? 'bg-primary text-[color:var(--color-primary-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
            onClick={() => onSetMiddlePanelMode('history')}
          >
            {t('detail.middlePanelHistoryTab')}
          </button>
          <button
            type="button"
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${middlePanelMode === 'ai-log' ? 'bg-primary text-[color:var(--color-primary-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
            onClick={() => onSetMiddlePanelMode('ai-log')}
          >
            {t('detail.middlePanelAiLogTab')}
          </button>
          <button
            type="button"
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${middlePanelMode === 'workflow' ? 'bg-primary text-[color:var(--color-primary-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
            onClick={() => onSetMiddlePanelMode('workflow')}
          >
            {t('detail.middlePanelWorkflowTab')}
          </button>
          <button
            type="button"
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${middlePanelMode === 'git-log' ? 'bg-primary text-[color:var(--color-primary-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
            onClick={() => onSetMiddlePanelMode('git-log')}
          >
            {t('detail.middlePanelGitLogTab')}
          </button>
        </div>
      </div>

      {middlePanelMode === 'history' && (
        <>
          {showCommitHistoryLoading ? (
            <MiddlePanelLoadingState />
          ) : commitHistoryItems.length > 0 ? (
            <div className="min-h-0 flex-1 space-y-2 overflow-auto pr-1">
              {commitHistoryItems.map((commit) => (
                <CommitHistoryItem key={commit.hash} commit={commit} activeCommitHash={activeCommitHash} setActiveCommitHash={setActiveCommitHash} />
              ))}
            </div>
          ) : (
            <EmptyMiddlePanel text={t('detail.middlePanelNoHistory')} />
          )}
        </>
      )}

      {middlePanelMode === 'ai-log' &&
        (hasAiLogContent ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60">
            <div className="min-h-0 flex-1 overflow-auto px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px]">
                {aiCommitStatusText && (
                  <span className={`inline-flex items-center gap-1.5 font-medium ${AI_COMMIT_STATUS_TEXT_CLASS[aiCommitStatus]}`}>
                    <AiStepStatusIcon status={aiCommitStatus === 'idle' ? 'pending' : aiCommitStatus} />
                    {aiCommitStatusText}
                  </span>
                )}
                {preflightItems.map((item) => (
                  <span key={item.key} className={`max-w-[220px] truncate ${PREFLIGHT_TEXT_CLASS_BY_TONE[item.tone]}`} title={item.title}>
                    {item.label}
                  </span>
                ))}
                {aiCommitUndoGraceActive && (
                  <span className="text-[color:var(--color-warning)]">
                    {t('detail.aiCommitUndoAuthActive')} {aiCommitUndoGraceRemainingSeconds}s
                  </span>
                )}
                {aiCommitUndoError && (
                  <span className="max-w-[360px] truncate text-[color:var(--color-destructive)]" title={aiCommitUndoError}>
                    {aiCommitUndoError}
                  </span>
                )}
              </div>
              {aiCommitBlockedReason ? (
                <p className="mt-1.5 text-[11px] text-[color:var(--color-warning)]">{aiCommitBlockedReason}</p>
              ) : (
                flowNodes.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5">
                    {flowNodes.map((node) => {
                      const lines = stepLogLines[node.data.key] ?? []
                      const canExpand = lines.length > 0
                      const isOpen = canExpand && (stepLogOverrides[node.data.key] ?? node.data.isFocused)
                      return (
                        <li key={node.id} className="min-w-0">
                          <button
                            type="button"
                            className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-left text-[11.5px] leading-5 transition-colors enabled:hover:bg-[color:var(--color-accent)]/60"
                            disabled={!canExpand}
                            aria-expanded={canExpand ? isOpen : undefined}
                            title={canExpand ? node.data.detail || node.data.label : node.data.label}
                            onClick={() => {
                              if (!canExpand) return
                              setStepLogOverrides((prev) => ({ ...prev, [node.data.key]: !(prev[node.data.key] ?? node.data.isFocused) }))
                            }}
                          >
                            <AiStepStatusIcon status={node.data.status} />
                            <span className={`shrink-0 font-medium ${node.data.status === 'pending' ? 'text-[color:var(--color-muted-foreground)]' : 'text-[color:var(--color-foreground)]'}`}>{node.data.label}</span>
                            <span className="shrink-0 text-[color:var(--color-muted-foreground)]/80">{getAiStepStatusText(node.data.status, t)}</span>
                            {!isOpen && node.data.detail && (
                              <>
                                <span className="shrink-0 text-[color:var(--color-muted-foreground)]/50">·</span>
                                <span className="min-w-0 truncate text-[color:var(--color-muted-foreground)]">{node.data.detail}</span>
                              </>
                            )}
                            {canExpand && <ChevronRight className={`ml-auto h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]/70 transition-transform ${isOpen ? 'rotate-90' : ''}`} strokeWidth={1.8} />}
                          </button>
                          {isOpen && <pre className="mb-1 ml-1 whitespace-pre-wrap break-words border-l-2 border-[color:var(--color-border)] pl-2.5 font-mono text-[10.5px] leading-[18px] text-[color:var(--color-muted-foreground)]">{lines.join('\n')}</pre>}
                        </li>
                      )
                    })}
                  </ul>
                )
              )}
            </div>
          </div>
        ) : (
          <EmptyMiddlePanel text={t('detail.middlePanelNoAiLog')} />
        ))}

      {middlePanelMode === 'workflow' && (
        <>
          {!workflowView || workflowView.graph.nodes.length === 0 ? (
            <EmptyMiddlePanel text={t('detail.middlePanelWorkflowNoGraph')} />
          ) : (
            <div className="min-h-0 flex-1 space-y-2 overflow-auto pr-1">
              <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 px-3 py-2">
                <p className="text-[11px] font-medium text-[color:var(--color-foreground)]">
                  {t('detail.gitWorkflowStatusTitle')} · {getWorkflowRunStatusText(workflowView.runState.status, t)}
                </p>
              </div>
              {buildWorkflowFlowSteps(workflowView.graph, t).map((step, index) => {
                const nodeState = workflowView.runState.nodeStates[step.nodeId]
                const status = nodeState?.status ?? 'idle'
                return (
                  <div
                    key={step.nodeId}
                    className={`rounded-[14px] border px-3 py-2 ${status === 'failed' ? 'border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)]' : status === 'succeeded' ? 'border-[color:var(--color-success)]/25 bg-[color:var(--color-success-background)]' : status === 'running' ? 'border-[color:var(--color-primary)]/35 bg-[color:var(--color-card)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-card)]'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="min-w-0 truncate text-[12px] font-semibold text-[color:var(--color-foreground)]">
                        <span className="mr-1.5 text-[color:var(--color-muted-foreground)]">{index + 1}.</span>
                        {step.label || t(step.labelKey as never)}
                      </p>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          status === 'succeeded'
                            ? 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]'
                            : status === 'failed'
                              ? 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)]'
                              : status === 'running'
                                ? 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]'
                                : 'bg-[color:var(--color-background-sunken)] text-[color:var(--color-muted-foreground)]'
                        }`}
                      >
                        {getWorkflowNodeStatusText(status, nodeState?.noOp, t)}
                      </span>
                    </div>
                    {step.failureTarget && <p className="mt-1 text-[10.5px] text-[color:var(--color-warning)]">{t('detail.middlePanelWorkflowFailureEdge', { target: step.failureTarget.label || t(step.failureTarget.labelKey as never) })}</p>}
                    {status === 'failed' && nodeState?.reason && <p className="mt-1 line-clamp-2 text-[10.5px] text-[color:var(--color-destructive)]">{nodeState.reason}</p>}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {middlePanelMode === 'git-log' && (
        <>
          {operationLogs.length > 0 ? (
            <div className="min-h-0 flex-1 space-y-2 overflow-auto pr-1">
              {operationLogs.map((result, index) => (
                <div key={`${result.operation}-${result.checkedAt}-${index}`} className={`rounded-[14px] border px-3 py-2 ${getOperationStatusClass(result)}`}>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[12px] font-semibold text-[color:var(--color-foreground)]">
                      {getOperationLabel(result.operation)} · {getOperationStatusText(result)}
                    </p>
                    <p className="text-[10.5px] text-[color:var(--color-muted-foreground)]">{formatLogTime(result.checkedAt)}</p>
                  </div>
                  {result.targetBranch && (
                    <p className="mt-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">
                      {t('detail.middlePanelTargetBranch')}: {result.targetBranch}
                    </p>
                  )}
                  {result.command && <p className="mt-1 font-mono text-[10.5px] text-[color:var(--color-muted-foreground)]">{result.command}</p>}
                  <pre className="mt-1 max-h-[140px] overflow-auto whitespace-pre-wrap break-words text-[10.5px] leading-5 text-[color:var(--color-foreground)]/88">{result.output}</pre>
                </div>
              ))}
            </div>
          ) : (
            <EmptyMiddlePanel text={t('detail.middlePanelNoGitLog')} />
          )}
        </>
      )}
    </div>
  )
}
