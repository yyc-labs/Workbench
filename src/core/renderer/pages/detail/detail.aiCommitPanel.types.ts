import type { UrlPopoverItem } from '../../components/UrlPopover'
import type { GitWorkflowRunState, PersistedGitWorkflowGraph } from './gitWorkflow.types'
import type { PanelGitOperationKind } from './detail.gitOperations'
import type { AiCommitStatus, AiStepState, GitOperationResult } from './detail.types'

export type OperationConfirmState = {
  operation: PanelGitOperationKind | 'undo-ai-commit' | 'undo-commit'
  message: string
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  helperText?: string
  riskLevel?: 'normal' | 'high'
  requireExactMatch?: string
} | null

export type BranchManagerMode = 'current' | 'upstream'

export type MiddlePanelMode = 'history' | 'log'

export type AiCommitLogEntry =
  | {
      id: string
      kind: 'ai-commit'
      startedAt: number
      status: AiCommitStatus
      steps: AiStepState[]
      rawText: string
    }
  | {
      id: string
      kind: 'git-op'
      startedAt: number
      result: GitOperationResult
    }
  | {
      id: string
      kind: 'workflow'
      startedAt: number
      status: GitWorkflowRunState['status']
      graph: PersistedGitWorkflowGraph
      runState: GitWorkflowRunState
    }

export type IndexedBranchCandidate = {
  name: string
  searchText: string
}

export type AiCommitPreflightItem = {
  key: string
  label: string
  title: string
  tone: 'success' | 'warning' | 'danger' | 'neutral'
}

/** 与 UrlPopoverItem 完全重合，直接别名：详情浮层/徽标/凭证动作全链路通用。 */
export type ProjectLinkItem = UrlPopoverItem
