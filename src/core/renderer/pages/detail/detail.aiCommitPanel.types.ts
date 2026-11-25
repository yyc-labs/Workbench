import type { UrlPopoverItem } from '../../components/UrlPopover'
import type { PanelGitOperationKind } from './detail.gitOperations'
import type { GitStashFileEntry } from './detail.types'

export type OperationConfirmState = {
  operation: PanelGitOperationKind | 'switch-stash' | 'stash-pop' | 'undo-ai-commit' | 'undo-commit'
  message: string
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  helperText?: string
  riskLevel?: 'normal' | 'high'
  requireExactMatch?: string
  /** 恢复暂存时展示将被改动的工作区文件，便于确认迁移范围。 */
  stashFiles?: GitStashFileEntry[]
  /** 恢复暂存时展示该 stash 的来源信息（git stash 标题）。 */
  stashSubject?: string
} | null

export type BranchManagerMode = 'current' | 'upstream'

export type MiddlePanelMode = 'history' | 'ai-log' | 'git-log' | 'workflow'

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
