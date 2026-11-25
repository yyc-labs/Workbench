import type {
  AiCommitTaskSnapshot,
  GitHistoryCommitInfo,
  GitRepositoryListResult,
  GitRepositorySnapshot,
  GitRepositorySummary,
  AiCommitStatus as SharedAiCommitStatus,
  GitConflictFileRequest as SharedGitConflictFileRequest,
  GitConflictFileResult as SharedGitConflictFileResult,
  GitFileDiffRequest as SharedGitFileDiffRequest,
  GitFileDiffResult as SharedGitFileDiffResult,
  GitFileDiffSidesRequest as SharedGitFileDiffSidesRequest,
  GitFileDiffSidesResult as SharedGitFileDiffSidesResult,
  GitOperationKind as SharedGitOperationKind,
  GitOperationResult as SharedGitOperationResult,
  GitResolveConflictRequest as SharedGitResolveConflictRequest,
  GitResolveConflictResult as SharedGitResolveConflictResult,
  GitSetFileStageRequest as SharedGitSetFileStageRequest,
  GitSetFileStageResult as SharedGitSetFileStageResult,
  GitStashFileEntry as SharedGitStashFileEntry,
} from '../../../shared/types'

export type AiCommitStatus = SharedAiCommitStatus
export type AiStepStatus = 'pending' | 'running' | 'success' | 'error'
export type AiStepKey = 'start' | 'stage' | 'ai' | 'message' | 'commit' | 'done'

export interface AiStepState {
  key: AiStepKey
  label: string
  status: AiStepStatus
  detail?: string
}

export type LatestCommitInfo = GitHistoryCommitInfo
export type DetailGitRepositoryList = GitRepositoryListResult
export type DetailGitRepositorySummary = GitRepositorySummary
export type DetailGitSnapshot = GitRepositorySnapshot
export type GitOperationKind = SharedGitOperationKind
export type GitOperationResult = SharedGitOperationResult
export type GitSetFileStageRequest = SharedGitSetFileStageRequest
export type GitSetFileStageResult = SharedGitSetFileStageResult
export type GitFileDiffRequest = SharedGitFileDiffRequest
export type GitFileDiffResult = SharedGitFileDiffResult
export type GitFileDiffSidesRequest = SharedGitFileDiffSidesRequest
export type GitFileDiffSidesResult = SharedGitFileDiffSidesResult
export type GitConflictFileRequest = SharedGitConflictFileRequest
export type GitConflictFileResult = SharedGitConflictFileResult
export type GitResolveConflictRequest = SharedGitResolveConflictRequest
export type GitResolveConflictResult = SharedGitResolveConflictResult
export type GitStashFileEntry = SharedGitStashFileEntry
export type GitDiffViewMode = 'unstaged' | 'staged'

export type AiCommitRestoreResult = Pick<AiCommitTaskSnapshot, 'status' | 'output'>

export type AiFlowNodeData = {
  key: AiStepKey
  label: string
  status: AiStepStatus
  detail?: string
  index: number
  isFocused: boolean
}

export type AiFlowNode = {
  id: AiStepKey
  data: AiFlowNodeData
}
