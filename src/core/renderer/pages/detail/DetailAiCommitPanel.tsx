import { type Dispatch, type MutableRefObject, type MouseEvent as ReactMouseEvent, type SetStateAction, useCallback, useEffect, useMemo, useState } from 'react'
import type { AiCommitUndoState } from '../../../shared/types'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { DetailAiCommitActionButton } from './DetailAiCommitActionButton'
import { DetailAiCommitBranchManagerModal } from './DetailAiCommitBranchManagerModal'
import { DetailAiCommitBranchPanel } from './DetailAiCommitBranchPanel'
import { DetailAiCommitChrome } from './DetailAiCommitChrome'
import { DetailAiCommitCommitModal } from './DetailAiCommitCommitModal'
import { DetailAiCommitFileTreePanel } from './DetailAiCommitFileTreePanel'
import { DetailAiCommitGitGuideModal } from './DetailAiCommitGitGuideModal'
import { DetailAiCommitMiddlePanel } from './DetailAiCommitMiddlePanel'
import { DetailAiCommitOperationConfirmModal } from './DetailAiCommitOperationConfirmModal'
import { DetailGitDiffContent } from './DetailGitDiffContent'
import { DetailGitStatusOptimizationModal } from './DetailGitStatusOptimizationModal'
import type { AiCommitPreflightItem, IndexedBranchCandidate, MiddlePanelMode, OperationConfirmState } from './detail.aiCommitPanel.types'
import { buildCommitHistoryDisplayItems } from './detail.commitHistory'
import { computeOperationState, getGitOperationItems, type OperationCardState, type PanelGitOperationKind } from './detail.gitOperations'
import type { AiCommitStatus, AiFlowNode, DetailGitRepositorySummary, DetailGitSnapshot, GitOperationKind, GitOperationResult, GitSetFileStageResult } from './detail.types'
import { beginGitTraceTiming, endGitTraceTiming } from './gitTrace'
import { useDetailBranchManagerState } from './useDetailBranchManagerState'
import { useDetailGitDiffState } from './useDetailGitDiffState'
import { useGitWorkflowRunner } from './useGitWorkflowRunner'

type DetailAiCommitPanelProps = {
  projectId: string
  activePane?: 'code' | 'aicommit'
  jumpToAiLogToken: number
  flowNodes: AiFlowNode[]
  aiRawText: string
  statusClass: string
  statusText: string
  gitSnapshot: DetailGitSnapshot | null
  gitSnapshotLoading: boolean
  gitSnapshotError: string | null
  gitRepositories: DetailGitRepositorySummary[]
  gitRepositoriesLoading: boolean
  gitRepositoriesError: string | null
  selectedGitRepositoryId: string | null
  onChangeGitRepository: (repoId: string) => void
  onRefreshGitRepositories: () => void
  onRefreshGitSnapshot: () => void
  activeCommitHash: string | null
  setActiveCommitHash: Dispatch<SetStateAction<string | null>>
  aiCommitUndo: AiCommitUndoState | null
  aiCommitUndoAuthActive: boolean
  aiCommitUndoAvailable: boolean
  aiCommitUndoActionAvailable: boolean
  aiCommitUndoRemainingSeconds: number
  aiCommitUndoGraceActive: boolean
  aiCommitUndoGraceRemainingSeconds: number
  aiCommitCanceling: boolean
  aiCommitUndoRunning: boolean
  aiCommitUndoError: string | null
  aiCommitStatus: AiCommitStatus
  isAiEnabled: boolean
  aiAutoCommitButtonRef: MutableRefObject<HTMLButtonElement | null>
  onAiAutoCommit: () => void
  onBeginUndoAiCommitAuth: () => Promise<boolean>
  onCancelUndoAiCommitAuth: () => Promise<void>
  onCancelAiCommit: () => void
  onUndoAiCommit: () => void
  onAiAutoCommitContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void
}

type GitChangedFile = DetailGitSnapshot['changedFiles'][number]
type CommitUndoState = { repoRoot: string; expectedHead: string; expiresAt: number }
const COMMIT_UNDO_WINDOW_MS = 15_000

function DetailAiCommitPanel({
  projectId,
  activePane = 'aicommit',
  jumpToAiLogToken,
  flowNodes,
  aiRawText,
  statusClass,
  statusText,
  gitSnapshot,
  gitSnapshotLoading,
  gitSnapshotError,
  gitRepositories,
  gitRepositoriesLoading,
  gitRepositoriesError,
  selectedGitRepositoryId,
  onChangeGitRepository,
  onRefreshGitRepositories,
  onRefreshGitSnapshot,
  activeCommitHash,
  setActiveCommitHash,
  aiCommitUndo,
  aiCommitUndoAuthActive,
  aiCommitUndoAvailable,
  aiCommitUndoActionAvailable,
  aiCommitUndoRemainingSeconds,
  aiCommitUndoGraceActive,
  aiCommitUndoGraceRemainingSeconds,
  aiCommitCanceling,
  aiCommitUndoRunning,
  aiCommitUndoError,
  aiCommitStatus,
  isAiEnabled,
  aiAutoCommitButtonRef,
  onAiAutoCommit,
  onBeginUndoAiCommitAuth,
  onCancelUndoAiCommitAuth,
  onCancelAiCommit,
  onUndoAiCommit,
  onAiAutoCommitContextMenu,
}: DetailAiCommitPanelProps) {
  const { t } = useI18n()
  const gitOperationItems = getGitOperationItems()
  const [middlePanelMode, setMiddlePanelMode] = useState<MiddlePanelMode>('history')
  const [runningOperation, setRunningOperation] = useState<GitOperationKind | null>(null)
  const [mergeTarget, setMergeTarget] = useState('')
  const [mergeSearchValue, setMergeSearchValue] = useState('')
  const [operationConfirmAck, setOperationConfirmAck] = useState(false)
  const [operationConfirm, setOperationConfirm] = useState<OperationConfirmState>(null)
  const [stashDetailsLoading, setStashDetailsLoading] = useState(false)
  const [operationLogs, setOperationLogs] = useState<GitOperationResult[]>([])
  const [stagingFilePath, setStagingFilePath] = useState<string | null>(null)
  const [bulkStageAction, setBulkStageAction] = useState<'stage' | 'unstage' | null>(null)
  const [fileActionError, setFileActionError] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [commitError, setCommitError] = useState<string | null>(null)
  const [commitPending, setCommitPending] = useState(false)
  const [commitModalOpen, setCommitModalOpen] = useState(false)
  const [commitUndo, setCommitUndo] = useState<CommitUndoState | null>(null)
  const [commitUndoRemainingMs, setCommitUndoRemainingMs] = useState(0)
  const [commitUndoRunning, setCommitUndoRunning] = useState(false)
  const [workflowConfirmAck, setWorkflowConfirmAck] = useState(false)

  const branch = gitSnapshot?.branch
  const changedFiles = gitSnapshot?.changedFiles ?? []
  const changedFileCount = gitSnapshot?.changedFileCount ?? changedFiles.length
  const changedFilesSuppressed = gitSnapshot?.changedFilesSuppressed ?? false
  const changedFilesMap = useMemo(() => {
    const map = new Map<string, GitChangedFile>()
    for (const item of changedFiles) map.set(item.path, item)
    return map
  }, [changedFiles])
  const recentCommits = gitSnapshot?.recentCommits ?? []
  const commitHistoryItems = useMemo(
    () =>
      buildCommitHistoryDisplayItems(recentCommits, {
        localHead: branch?.oid,
        upstreamHead: branch?.upstreamOid,
        hasUpstream: Boolean(branch?.upstream),
        upstreamGone: branch?.upstreamGone ?? false,
        branchAhead: branch?.ahead ?? 0,
        branchBehind: branch?.behind ?? 0,
      }),
    [recentCommits, branch?.oid, branch?.upstreamOid, branch?.upstream, branch?.upstreamGone, branch?.ahead, branch?.behind],
  )
  const currentBranch = branch?.current || t('detail.noBranch')
  const upstreamBranch = branch?.upstream || t('detail.noUpstream')
  const remoteBranches = branch?.remoteBranches ?? []
  const localBranches = branch?.localBranches ?? []
  const conflictedCount = gitSnapshot?.conflictedFileCount ?? changedFiles.filter((file) => file.scope === 'conflicted').length
  const stagedFileCount = changedFiles.filter((file) => file.staged).length
  const hasWorkingTreeChanges = changedFileCount > 0
  const hasConflicts = conflictedCount > 0
  const hasStash = gitSnapshot?.hasStash ?? false
  const gitSnapshotPending = gitRepositoriesLoading || (!gitSnapshot && !gitSnapshotError)
  const isGitSnapshotChecking = gitSnapshotLoading || gitSnapshotPending
  const showBranchRemoteLoading = isGitSnapshotChecking || runningOperation === 'switch' || runningOperation === 'switch-stash'
  const showCommitHistoryLoading = isGitSnapshotChecking
  const branchAhead = branch?.ahead ?? 0
  const branchBehind = branch?.behind ?? 0
  const hasUpstream = Boolean(branch?.upstream)
  const upstreamGone = branch?.upstreamGone ?? false
  const gitOperationsUnavailable = !gitSnapshot?.isGitRepository || isGitSnapshotChecking || changedFilesSuppressed
  const commitBlockedReason = gitOperationsUnavailable
    ? isGitSnapshotChecking
      ? t('detail.gitSnapshotLoadingHint')
      : t('detail.gitRepositoryUnavailableHint')
    : hasConflicts
      ? t('detail.gitHintHasConflicts')
      : stagingFilePath || bulkStageAction
        ? t('detail.commitStagedChangesPending')
        : stagedFileCount === 0
          ? t('detail.commitStagedNoChanges')
          : null
  const aiCommitBlockedReason = changedFilesSuppressed ? t('detail.aiCommitBlockedDescription') : null
  const gitErrorMessages = useMemo(() => {
    const messages = [gitRepositoriesError, gitSnapshotError].filter((value): value is string => Boolean(value))
    return Array.from(new Set(messages))
  }, [gitRepositoriesError, gitSnapshotError])
  const appendOperationLog = useCallback((result: GitOperationResult) => {
    setOperationLogs((prev) => [result, ...prev].slice(0, 50))
  }, [])
  const {
    branchManagerDangerText,
    branchManagerError,
    branchManagerLoading,
    branchManagerMode,
    currentBranchInputRef,
    currentManagerDeleteTarget,
    currentManagerInput,
    gitGuideOpen,
    handleCreateLocalBranch,
    handleCreateRemoteBranchFromUpstream,
    handleDeleteLocalBranch,
    handleSetUpstream,
    setBranchManagerMode,
    setCurrentManagerDeleteTarget,
    setCurrentManagerInput,
    setGitGuideOpen,
    setUpstreamManagerBranchName,
    setUpstreamManagerDangerAck,
    setUpstreamManagerRemoteName,
    upstreamBranchInputRef,
    upstreamManagerBranchName,
    upstreamManagerDangerAck,
    upstreamManagerRemoteName,
  } = useDetailBranchManagerState({
    activePane,
    branchUpstream: branch?.upstream,
    gitSnapshot,
    onOperationResult: appendOperationLog,
    onRefreshGitSnapshot,
    t,
  })
  const [gitStatusOptOpen, setGitStatusOptOpen] = useState(false)
  const {
    activeDiffFile,
    activeDiffFilePath,
    activeDiffSupportsStaged,
    activeDiffSupportsUnstaged,
    conflictData,
    conflictError,
    conflictLoading,
    conflictSaving,
    diffContent,
    diffError,
    diffLoading,
    diffSides,
    diffTruncated,
    diffViewMode,
    diffViewOpen,
    handleDiffViewClose,
    handleDiffViewModeChange,
    handleLoadConflict,
    handleSaveConflict,
    openDiffViewForFile,
  } = useDetailGitDiffState({
    activePane,
    changedFilesMap,
    gitSnapshot,
    onFileActionErrorChange: setFileActionError,
    onRefreshGitSnapshot,
    t,
  })
  const gitWorkflowRunner = useGitWorkflowRunner({
    projectId,
    gitSnapshot,
    onRefreshGitSnapshot,
    onOperationResult: appendOperationLog,
    aiCommit: {
      status: aiCommitStatus,
      onRun: onAiAutoCommit,
      onCancel: onCancelAiCommit,
    },
  })

  const handleRunWorkflowFromBranchIcon = useCallback(() => {
    setMiddlePanelMode('workflow')
    void gitWorkflowRunner.startWorkflow().then((started) => {
      if (!started) toast.warning(t('detail.gitWorkflowRunFromBranchFailed'))
    })
  }, [gitWorkflowRunner, setMiddlePanelMode, t])

  useEffect(() => {
    setWorkflowConfirmAck(false)
  }, [gitWorkflowRunner.pendingConfirmation?.nodeId])

  useEffect(() => {
    if (!gitWorkflowRunner.pendingCommit) return
    gitWorkflowRunner.setRuntimeCommitMessage(gitWorkflowRunner.pendingCommit.presetMessage)
  }, [gitWorkflowRunner.pendingCommit?.nodeId, gitWorkflowRunner.pendingCommit?.presetMessage, gitWorkflowRunner.setRuntimeCommitMessage])

  const preflightItems = useMemo<AiCommitPreflightItem[]>(() => {
    if (isGitSnapshotChecking) {
      return [
        {
          key: 'loading',
          label: t('detail.preflightLoading'),
          title: t('detail.preflightLoading'),
          tone: 'neutral',
        },
      ]
    }
    if (!gitSnapshot?.isGitRepository) {
      return [
        {
          key: 'not-git',
          label: t('detail.preflightNotGit'),
          title: t('detail.preflightNotGitTitle'),
          tone: 'danger',
        },
      ]
    }
    if (changedFilesSuppressed) {
      return [
        {
          key: 'suppressed',
          label: t('detail.repositorySelectorChanges', { count: changedFileCount }),
          title: t('detail.gitSnapshotSuppressed'),
          tone: 'warning',
        },
      ]
    }

    const items: AiCommitPreflightItem[] = []
    if (!hasWorkingTreeChanges) {
      items.push({
        key: 'clean',
        label: t('detail.preflightClean'),
        title: t('detail.preflightCleanTitle'),
        tone: 'neutral',
      })
    }
    if (hasConflicts) {
      items.push({
        key: 'conflicts',
        label: t('detail.preflightConflicts', { count: conflictedCount }),
        title: t('detail.preflightConflictsTitle'),
        tone: 'danger',
      })
    }
    if (branchBehind > 0) {
      items.push({
        key: 'behind',
        label: t('detail.preflightBehind', { count: branchBehind }),
        title: t('detail.preflightBehindTitle'),
        tone: 'warning',
      })
    }
    if (branch?.detached) {
      items.push({
        key: 'detached',
        label: t('detail.preflightDetached'),
        title: t('detail.preflightDetachedTitle'),
        tone: 'warning',
      })
    }
    if (!hasUpstream && !branch?.detached) {
      items.push({
        key: 'no-upstream',
        label: t('detail.preflightNoUpstream'),
        title: t('detail.preflightNoUpstreamTitle'),
        tone: 'warning',
      })
    }
    if (items.length > 0) return items

    return [
      {
        key: 'ready',
        label: t('detail.preflightReady', { count: changedFileCount }),
        title: t('detail.preflightReadyTitle'),
        tone: 'success',
      },
    ]
  }, [branch?.detached, branchBehind, changedFileCount, changedFilesSuppressed, conflictedCount, gitSnapshot?.isGitRepository, isGitSnapshotChecking, hasConflicts, hasUpstream, hasWorkingTreeChanges, t])

  const localMergeCandidates = useMemo<IndexedBranchCandidate[]>(
    () =>
      localBranches
        .filter((name) => name !== currentBranch)
        .map((name) => ({
          name,
          searchText: name.toLowerCase(),
        })),
    [localBranches, currentBranch],
  )

  const remoteMergeCandidates = useMemo<IndexedBranchCandidate[]>(
    () =>
      remoteBranches
        .filter((name) => name !== currentBranch)
        .map((name) => ({
          name,
          searchText: name.toLowerCase(),
        })),
    [remoteBranches, currentBranch],
  )

  useEffect(() => {
    if (jumpToAiLogToken <= 0) return
    setMiddlePanelMode('ai-log')
  }, [jumpToAiLogToken])

  useEffect(() => {
    if (activePane === 'aicommit') return
    setCommitUndo(null)
    setCommitUndoRemainingMs(0)
    setMergeSearchValue('')
    setOperationConfirm(null)
    setOperationConfirmAck(false)
    setCommitModalOpen(false)
  }, [activePane])

  useEffect(() => {
    if (!commitUndo) {
      setCommitUndoRemainingMs(0)
      return
    }
    const updateRemaining = () => {
      const remaining = Math.max(0, commitUndo.expiresAt - Date.now())
      setCommitUndoRemainingMs(remaining)
      if (remaining <= 0) setCommitUndo(null)
    }
    updateRemaining()
    const timer = window.setInterval(updateRemaining, 250)
    return () => window.clearInterval(timer)
  }, [commitUndo])

  useEffect(() => {
    if (!operationConfirm) return
    setOperationConfirmAck(false)
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOperationConfirm(null)
    }
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('keydown', handleEscape)
    }
  }, [operationConfirm])

  useEffect(() => {
    if (!operationConfirm || operationConfirm.operation !== 'undo-ai-commit') return
    if (aiCommitUndoActionAvailable) return
    setOperationConfirm(null)
  }, [aiCommitUndoActionAvailable, operationConfirm])

  const operationStates = useMemo<Record<PanelGitOperationKind, OperationCardState>>(() => {
    if (gitOperationsUnavailable) {
      const hint = gitSnapshotLoading ? t('detail.gitSnapshotLoadingHint') : t('detail.gitRepositoryUnavailableHint')
      return {
        fetch: { disabled: true, hint },
        pull: { disabled: true, hint },
        push: { disabled: true, hint },
        switch: { disabled: true, hint },
        merge: { disabled: true, hint },
      }
    }

    return {
      fetch: computeOperationState('fetch', {
        hasConflicts,
        hasWorkingTreeChanges,
        branchAhead,
        branchBehind,
        hasUpstream,
        upstreamGone,
        mergeTarget,
        currentBranch,
        localBranches,
        remoteBranches,
        runningOperation,
      }),
      pull: computeOperationState('pull', {
        hasConflicts,
        hasWorkingTreeChanges,
        branchAhead,
        branchBehind,
        hasUpstream,
        upstreamGone,
        mergeTarget,
        currentBranch,
        localBranches,
        remoteBranches,
        runningOperation,
      }),
      push: computeOperationState('push', {
        hasConflicts,
        hasWorkingTreeChanges,
        branchAhead,
        branchBehind,
        hasUpstream,
        upstreamGone,
        mergeTarget,
        currentBranch,
        localBranches,
        remoteBranches,
        runningOperation,
      }),
      switch: computeOperationState('switch', {
        hasConflicts,
        hasWorkingTreeChanges,
        branchAhead,
        branchBehind,
        hasUpstream,
        upstreamGone,
        mergeTarget,
        currentBranch,
        localBranches,
        remoteBranches,
        runningOperation,
      }),
      merge: computeOperationState('merge', {
        hasConflicts,
        hasWorkingTreeChanges,
        branchAhead,
        branchBehind,
        hasUpstream,
        upstreamGone,
        mergeTarget,
        currentBranch,
        localBranches,
        remoteBranches,
        runningOperation,
      }),
    }
  }, [hasConflicts, hasWorkingTreeChanges, branchAhead, branchBehind, hasUpstream, upstreamGone, mergeTarget, currentBranch, localBranches, remoteBranches, runningOperation, gitOperationsUnavailable, gitSnapshotLoading, t])

  const stashRestoreState = useMemo<OperationCardState>(() => {
    if (gitOperationsUnavailable) {
      return { disabled: true, hint: gitSnapshotLoading ? t('detail.gitSnapshotLoadingHint') : t('detail.gitRepositoryUnavailableHint') }
    }
    if (runningOperation && runningOperation !== 'stash-pop') {
      return { disabled: true, hint: t('detail.gitHintAnotherOperationRunning') }
    }
    if (hasConflicts) return { disabled: true, hint: t('detail.gitHintHasConflicts') }
    if (hasWorkingTreeChanges) return { disabled: true, hint: t('detail.gitHintDirtyBeforeStashPop') }
    if (!hasStash) return { disabled: true, hint: t('detail.gitHintNoStash') }
    return { disabled: false, hint: t('detail.gitHintStashRestorable') }
  }, [gitOperationsUnavailable, gitSnapshotLoading, runningOperation, hasConflicts, hasWorkingTreeChanges, hasStash, t])

  const setFileStaged = async (file: GitChangedFile, stage: boolean) => {
    if (!gitSnapshot || stagingFilePath || bulkStageAction) return
    const traceStartedAt = beginGitTraceTiming()
    setFileActionError(null)
    setStagingFilePath(file.path)
    try {
      const result: GitSetFileStageResult = await window.electronAPI.setGitFileStage({
        repoRoot: gitSnapshot.repoRoot,
        filePath: file.path,
        stage,
      })
      if (!result.ok) {
        setFileActionError(result.error || result.output || t('detail.gitFileStageFailed'))
      }
    } catch (error) {
      setFileActionError(error instanceof Error ? error.message : String(error))
    } finally {
      // 权威完整刷新（O3）：skip/失败也刷新，不得省略。
      await onRefreshGitSnapshot()
      endGitTraceTiming('file-stage', traceStartedAt)
      setStagingFilePath(null)
    }
  }

  const setAllFilesStaged = async (stage: boolean) => {
    if (!gitSnapshot || stagingFilePath || bulkStageAction) return
    const files = changedFiles.filter((file) => (stage ? (file.unstaged || file.scope === 'untracked') && file.scope !== 'conflicted' : file.staged && file.scope !== 'conflicted'))
    if (files.length === 0) return

    setFileActionError(null)
    setBulkStageAction(stage ? 'stage' : 'unstage')
    const traceStartedAt = beginGitTraceTiming()
    let failedCount = 0
    try {
      for (const file of files) {
        const result: GitSetFileStageResult = await window.electronAPI.setGitFileStage({
          repoRoot: gitSnapshot.repoRoot,
          filePath: file.path,
          stage,
        })
        if (!result.ok) failedCount += 1
      }
      if (failedCount > 0) {
        setFileActionError(t('detail.gitFilesStageFailed', { count: failedCount }))
      }
    } catch (error) {
      setFileActionError(error instanceof Error ? error.message : String(error))
    } finally {
      try {
        // 权威完整刷新（O3）：skip/失败也刷新，不得省略。
        await onRefreshGitSnapshot()
      } finally {
        endGitTraceTiming('file-stage-bulk', traceStartedAt)
        setBulkStageAction(null)
      }
    }
  }

  const requestCommitStagedChanges = () => {
    if (commitBlockedReason || commitPending) return
    setCommitError(null)
    setCommitModalOpen(true)
  }

  const commitStagedChanges = async () => {
    const message = commitMessage.trim()
    if (!gitSnapshot || commitPending || commitBlockedReason || !message) return

    const traceStartedAt = beginGitTraceTiming()
    setCommitError(null)
    setCommitPending(true)
    try {
      const result = await window.electronAPI.runGitOperation({
        repoRoot: gitSnapshot.repoRoot,
        operation: 'commit',
        message,
      })
      appendOperationLog(result)
      if (result.ok) {
        if (result.commitHead) setCommitUndo({ repoRoot: result.repoRoot, expectedHead: result.commitHead, expiresAt: Date.now() + COMMIT_UNDO_WINDOW_MS })
        setCommitMessage('')
        setCommitModalOpen(false)
        setMiddlePanelMode('history')
      } else {
        setCommitError(result.error || result.output || t('detail.gitCommitFailed'))
        setMiddlePanelMode('git-log')
      }
    } catch (error) {
      const output = error instanceof Error ? error.message : String(error)
      setCommitError(output)
      const failedResult: GitOperationResult = {
        repoRoot: gitSnapshot.repoRoot,
        operation: 'commit',
        ok: false,
        checkedAt: Date.now(),
        command: '',
        output,
        exitCode: null,
        error: output,
      }
      appendOperationLog(failedResult)
      setMiddlePanelMode('git-log')
    } finally {
      try {
        // 权威完整刷新（O3）：commitHead 只用于 undo 校验，面板新历史靠这次刷新。
        await onRefreshGitSnapshot()
      } finally {
        endGitTraceTiming('commit', traceStartedAt)
        setCommitPending(false)
      }
    }
  }

  const handleOpenDiffForFile = useCallback(
    (filePath: string) => {
      if (!changedFilesMap.has(filePath)) return
      setFileActionError(null)
      openDiffViewForFile(filePath)
    },
    [changedFilesMap, openDiffViewForFile],
  )

  const requestGitOperation = (operation: PanelGitOperationKind | 'switch-stash') => {
    // 暂存并切换复用 switch 的目标校验结果。
    const state = operation === 'switch-stash' ? operationStates.switch : operationStates[operation]
    if (state.disabled || !gitSnapshot) return

    const message =
      operation === 'switch-stash'
        ? t('detail.operationConfirmSwitchStashMessage', { targetBranch: mergeTarget })
        : operation === 'merge'
          ? t('detail.operationConfirmMergeMessage', { targetBranch: mergeTarget, currentBranch })
          : operation === 'switch'
            ? t('detail.operationConfirmSwitchMessage', { targetBranch: mergeTarget })
            : operation === 'pull'
              ? t('detail.operationConfirmPullMessage', { currentBranch })
              : operation === 'push'
                ? t('detail.operationConfirmPushMessage', { currentBranch })
                : t('detail.operationConfirmFetchMessage')

    const isSwitchLike = operation === 'switch' || operation === 'switch-stash'
    const helperText = operation === 'switch-stash' ? t('detail.operationConfirmSwitchStashHelper') : operation === 'switch' && hasWorkingTreeChanges ? t('detail.operationConfirmSwitchDirtyHelper') : undefined

    setOperationConfirm({
      operation,
      message,
      ...(operation === 'switch-stash' ? { title: t('detail.operationConfirmSwitchStashTitle') } : {}),
      ...(helperText ? { helperText } : {}),
      riskLevel: isSwitchLike ? 'high' : 'normal',
      requireExactMatch: isSwitchLike ? mergeTarget : undefined,
    })
  }

  const requestRestoreStash = async () => {
    if (stashRestoreState.disabled || !gitSnapshot || stashDetailsLoading) return
    setStashDetailsLoading(true)
    try {
      // 按需读取 stash 内容，让用户确认到底会迁移哪些文件。
      const details = await window.electronAPI.getGitStashDetails(gitSnapshot.repoRoot)
      if (!details.ok) {
        toast.error(details.error || t('detail.stashDetailsFailed'))
        return
      }
      setOperationConfirm({
        operation: 'stash-pop',
        message: t('detail.operationConfirmStashPopMessage'),
        title: t('detail.operationConfirmStashPopTitle'),
        helperText: t('detail.operationConfirmStashPopHelper'),
        riskLevel: 'normal',
        ...(details.files.length > 0 ? { stashFiles: details.files } : {}),
        ...(details.subject ? { stashSubject: details.subject } : {}),
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('detail.stashDetailsFailed'))
    } finally {
      setStashDetailsLoading(false)
    }
  }

  const requestUndoCommit = () => {
    if (!commitUndo || commitUndoRunning) return
    setOperationConfirm({
      operation: 'undo-commit',
      message: t('detail.operationConfirmUndoCommitMessage'),
      title: t('detail.operationConfirmUndoCommitTitle'),
      confirmLabel: t('detail.operationConfirmUndoCommitConfirm'),
      cancelLabel: t('detail.operationConfirmUndoCommitCancel'),
      helperText: t('detail.operationConfirmUndoCommitHelper'),
      riskLevel: 'high',
    })
  }

  const runUndoCommit = async () => {
    if (!commitUndo || commitUndoRunning || !gitSnapshot) return
    const traceStartedAt = beginGitTraceTiming()
    setCommitUndoRunning(true)
    try {
      const result = await window.electronAPI.runGitOperation({ repoRoot: commitUndo.repoRoot, operation: 'undo-commit', expectedHead: commitUndo.expectedHead })
      appendOperationLog(result)
      if (result.ok) setCommitUndo(null)
      else setMiddlePanelMode('git-log')
    } catch (error) {
      const output = error instanceof Error ? error.message : String(error)
      appendOperationLog({ repoRoot: commitUndo.repoRoot, operation: 'undo-commit', ok: false, checkedAt: Date.now(), command: '', output, exitCode: null, error: output })
      setMiddlePanelMode('git-log')
    } finally {
      // 权威完整刷新（O3）：skip/失败也刷新，不得省略。
      await onRefreshGitSnapshot()
      endGitTraceTiming('undo-commit', traceStartedAt)
      setCommitUndoRunning(false)
    }
  }

  const requestUndoAiCommit = useCallback(async () => {
    if (!aiCommitUndoAvailable || !aiCommitUndoActionAvailable || aiCommitUndoRunning) return
    const ready = await onBeginUndoAiCommitAuth()
    if (!ready) return
    setOperationConfirm({
      operation: 'undo-ai-commit',
      message: '',
      title: t('detail.operationConfirmUndoTitle'),
      confirmLabel: t('detail.operationConfirmUndoConfirm'),
      cancelLabel: t('detail.operationConfirmUndoCancel'),
      riskLevel: 'normal',
    })
  }, [aiCommitUndoActionAvailable, aiCommitUndoAvailable, aiCommitUndoRunning, onBeginUndoAiCommitAuth, t])

  const runGitOperation = async (operation: PanelGitOperationKind | 'switch-stash' | 'stash-pop') => {
    const state = operation === 'switch-stash' ? operationStates.switch : operation === 'stash-pop' ? stashRestoreState : operationStates[operation]
    if (state.disabled || !gitSnapshot) return

    const traceStartedAt = beginGitTraceTiming()
    setRunningOperation(operation)
    try {
      const result = await window.electronAPI.runGitOperation({
        repoRoot: gitSnapshot.repoRoot,
        operation,
        targetBranch: operation === 'merge' || operation === 'switch' || operation === 'switch-stash' ? mergeTarget : undefined,
      })
      setOperationLogs((prev) => [result, ...prev].slice(0, 50))
      if (!result.ok && !result.skipped) setMiddlePanelMode('git-log')
    } catch (error) {
      const failedResult: GitOperationResult = {
        repoRoot: gitSnapshot.repoRoot,
        operation,
        ok: false,
        checkedAt: Date.now(),
        command: '',
        output: error instanceof Error ? error.message : String(error),
        exitCode: null,
        error: error instanceof Error ? error.message : String(error),
      }
      setOperationLogs((prev) => [failedResult, ...prev].slice(0, 50))
      setMiddlePanelMode('git-log')
    } finally {
      // 权威完整刷新（O3）：skip/失败也刷新，不得省略。
      await onRefreshGitSnapshot()
      endGitTraceTiming(`op:${operation}`, traceStartedAt)
      setRunningOperation(null)
    }
  }

  const pendingOperationLabel = operationConfirm
    ? operationConfirm.operation === 'undo-ai-commit'
      ? t('detail.operationConfirmUndoConfirm')
      : operationConfirm.operation === 'undo-commit'
        ? t('detail.operationConfirmUndoCommitConfirm')
        : operationConfirm.operation === 'stash-pop'
          ? t('detail.gitOpStashPop')
          : operationConfirm.operation === 'switch-stash'
            ? t('detail.gitOpSwitchStash')
            : (gitOperationItems.find((item) => item.key === operationConfirm.operation)?.label ?? 'Git')
    : 'Git'
  const pendingOperation = operationConfirm?.operation ?? null
  const pendingOperationMessage = pendingOperation === 'undo-ai-commit' ? (aiCommitUndoGraceActive ? t('detail.operationConfirmUndoMessageGrace', { seconds: aiCommitUndoGraceRemainingSeconds }) : t('detail.operationConfirmUndoMessage')) : (operationConfirm?.message ?? '')
  const confirmExactMatch = operationConfirm?.requireExactMatch ?? ''
  const confirmNeedsAck = Boolean(confirmExactMatch)
  const confirmAckPassed = !confirmNeedsAck || operationConfirmAck
  const pendingOperationTitle = pendingOperation === 'undo-ai-commit' ? t('detail.operationConfirmUndoTitle') : operationConfirm?.title
  const pendingOperationConfirmLabel = pendingOperation === 'undo-ai-commit' ? t('detail.operationConfirmUndoConfirm') : operationConfirm?.confirmLabel
  const pendingOperationCancelLabel = pendingOperation === 'undo-ai-commit' ? t('detail.operationConfirmUndoCancel') : operationConfirm?.cancelLabel
  const pendingOperationHelperText = pendingOperation === 'undo-ai-commit' ? (aiCommitUndoGraceActive ? t('detail.operationConfirmUndoHelper') : t('detail.operationConfirmUndoHelperGrace')) : operationConfirm?.helperText

  return (
    <>
      <DetailAiCommitChrome
        activePane={activePane}
        changedFileCount={changedFileCount}
        changedFilesSuppressed={changedFilesSuppressed}
        gitSnapshot={gitSnapshot}
        gitRepositories={gitRepositories}
        gitRepositoriesLoading={gitRepositoriesLoading}
        selectedGitRepositoryId={selectedGitRepositoryId}
        onChangeGitRepository={onChangeGitRepository}
        onRefreshGitRepositories={onRefreshGitRepositories}
        onOpenGitStatusOptimization={() => setGitStatusOptOpen(true)}
      />
      <div className="relative flex h-full min-h-0 min-w-0 flex-col" style={{ contain: 'layout paint', isolation: 'isolate' }}>
        <div className="flex h-full min-h-0 flex-col gap-4">
          {gitErrorMessages.map((message) => (
            <div key={message} className="shrink-0 rounded-[14px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-3 py-2 text-xs text-[color:var(--color-destructive)]">
              {message}
            </div>
          ))}

          <section className="flex min-h-0 flex-1 gap-3 overflow-hidden">
            <div className="flex min-h-0 w-[min(360px,32%)] min-w-[240px] shrink-0 flex-col">
              <DetailAiCommitFileTreePanel
                activeFilePath={diffViewOpen ? activeDiffFilePath : null}
                bulkStageAction={bulkStageAction}
                changedFileCount={changedFileCount}
                changedFiles={changedFiles}
                changedFilesSuppressed={changedFilesSuppressed}
                conflictedCount={conflictedCount}
                fileActionError={fileActionError}
                gitSnapshotLoading={isGitSnapshotChecking}
                onRefresh={onRefreshGitSnapshot}
                onSelectFile={handleOpenDiffForFile}
                onSetAllFilesStaged={setAllFilesStaged}
                onSetFileStaged={setFileStaged}
                stagingFilePath={stagingFilePath}
              />
            </div>

            {diffViewOpen && activeDiffFile ? (
              <DetailGitDiffContent
                activeFile={activeDiffFile}
                canViewStaged={activeDiffSupportsStaged}
                canViewUnstaged={activeDiffSupportsUnstaged}
                conflictData={conflictData}
                conflictError={conflictError}
                conflictLoading={conflictLoading}
                conflictSaving={conflictSaving}
                diffContent={diffContent}
                diffError={diffError}
                diffLoading={diffLoading}
                diffSides={diffSides}
                diffTruncated={diffTruncated}
                diffViewMode={diffViewMode}
                onChangeDiffViewMode={handleDiffViewModeChange}
                onClose={handleDiffViewClose}
                onLoadConflict={handleLoadConflict}
                onSaveConflict={handleSaveConflict}
              />
            ) : (
              <div className="flex min-h-0 min-w-0 flex-1 gap-3">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <DetailAiCommitMiddlePanel
                    activeCommitHash={activeCommitHash}
                    aiCommitBlockedReason={aiCommitBlockedReason}
                    aiCommitStatusClass={statusClass}
                    aiCommitStatusText={statusText}
                    aiCommitUndoError={aiCommitUndoError}
                    aiCommitUndoGraceActive={aiCommitUndoGraceActive}
                    aiCommitUndoGraceRemainingSeconds={aiCommitUndoGraceRemainingSeconds}
                    aiRawText={aiRawText}
                    commitHistoryItems={commitHistoryItems}
                    flowNodes={flowNodes}
                    middlePanelMode={middlePanelMode}
                    onSetMiddlePanelMode={setMiddlePanelMode}
                    operationLogs={operationLogs}
                    preflightItems={preflightItems}
                    setActiveCommitHash={setActiveCommitHash}
                    showCommitHistoryLoading={showCommitHistoryLoading}
                    workflowView={{ graph: gitWorkflowRunner.graph, runState: gitWorkflowRunner.runState }}
                  />
                </div>

                <div className="flex min-h-0 w-[min(300px,32%)] min-w-[240px] shrink-0 flex-col">
                  <DetailAiCommitBranchPanel
                    aiCommitAction={
                      <DetailAiCommitActionButton
                        aiCommitBlockedReason={aiCommitBlockedReason}
                        aiCommitCanceling={aiCommitCanceling}
                        aiCommitStatus={aiCommitStatus}
                        aiCommitUndo={aiCommitUndo}
                        aiCommitUndoAuthActive={aiCommitUndoAuthActive}
                        aiCommitUndoAvailable={aiCommitUndoAvailable}
                        aiCommitUndoGraceActive={aiCommitUndoGraceActive}
                        aiCommitUndoGraceRemainingSeconds={aiCommitUndoGraceRemainingSeconds}
                        aiCommitUndoRemainingSeconds={aiCommitUndoRemainingSeconds}
                        aiCommitUndoRunning={aiCommitUndoRunning}
                        buttonRef={aiAutoCommitButtonRef}
                        isAiEnabled={isAiEnabled}
                        onCancel={onCancelAiCommit}
                        onContextMenu={onAiAutoCommitContextMenu}
                        onRun={onAiAutoCommit}
                        onUndo={() => {
                          void requestUndoAiCommit()
                        }}
                      />
                    }
                    branchAhead={branchAhead}
                    branchBehind={branchBehind}
                    commitBlockedReason={commitBlockedReason}
                    commitPending={commitPending}
                    commitUndoAvailable={Boolean(commitUndo)}
                    commitUndoRemainingSeconds={Math.ceil(commitUndoRemainingMs / 1000)}
                    commitUndoRunning={commitUndoRunning}
                    currentBranch={currentBranch}
                    showStashSwitchTip={hasWorkingTreeChanges && !hasConflicts && !gitOperationsUnavailable}
                    hasStash={hasStash}
                    stashRestoreLoading={stashDetailsLoading}
                    stashRestoreState={stashRestoreState}
                    onRequestRestoreStash={() => {
                      void requestRestoreStash()
                    }}
                    localMergeCandidates={localMergeCandidates}
                    remoteMergeCandidates={remoteMergeCandidates}
                    mergeTarget={mergeTarget}
                    mergeSearchValue={mergeSearchValue}
                    onChangeMergeSearchValue={setMergeSearchValue}
                    onOpenCurrentBranchManager={() => setBranchManagerMode('current')}
                    onOpenGitGuide={() => setGitGuideOpen(true)}
                    onRunWorkflow={handleRunWorkflowFromBranchIcon}
                    onOpenUpstreamManager={() => setBranchManagerMode('upstream')}
                    onRequestCommit={requestCommitStagedChanges}
                    onRequestUndoCommit={requestUndoCommit}
                    onRequestGitOperation={requestGitOperation}
                    onRequestSwitchWithStash={() => requestGitOperation('switch-stash')}
                    onSelectMergeTarget={setMergeTarget}
                    operationStates={operationStates}
                    runningOperation={runningOperation}
                    showBranchRemoteLoading={showBranchRemoteLoading}
                    upstreamBranch={upstreamBranch}
                  />
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
      <DetailAiCommitOperationConfirmModal
        confirmAckPassed={confirmAckPassed}
        confirmExactMatch={confirmExactMatch}
        confirmNeedsAck={confirmNeedsAck}
        onChangeConfirmAck={setOperationConfirmAck}
        onClose={() => {
          const shouldCancelUndoAuth = operationConfirm?.operation === 'undo-ai-commit'
          setOperationConfirm(null)
          if (shouldCancelUndoAuth) {
            void onCancelUndoAiCommitAuth()
          }
        }}
        onConfirm={() => {
          if (!pendingOperation) return
          setOperationConfirm(null)
          if (pendingOperation === 'undo-ai-commit') {
            void onUndoAiCommit()
            return
          }
          if (pendingOperation === 'undo-commit') {
            void runUndoCommit()
            return
          }
          setMiddlePanelMode('git-log')
          void runGitOperation(pendingOperation)
        }}
        open={Boolean(operationConfirm)}
        pendingOperationLabel={pendingOperationLabel}
        pendingOperationMessage={pendingOperationMessage}
        relatedFiles={operationConfirm?.stashFiles}
        relatedSubject={operationConfirm?.stashSubject}
        riskLevel={operationConfirm?.riskLevel}
        title={pendingOperationTitle}
        confirmLabel={pendingOperationConfirmLabel}
        cancelLabel={pendingOperationCancelLabel}
        helperText={pendingOperationHelperText}
      />
      <DetailAiCommitCommitModal
        aiCommitStatus={aiCommitStatus}
        blockedReason={commitBlockedReason}
        commitError={commitError}
        commitMessage={commitMessage}
        committing={commitPending}
        isAiEnabled={isAiEnabled}
        onChangeCommitMessage={setCommitMessage}
        onAiCommit={onAiAutoCommit}
        onClose={() => {
          if (commitPending) return
          setCommitModalOpen(false)
        }}
        onCommit={() => {
          void commitStagedChanges()
        }}
        open={commitModalOpen}
        stagedFileCount={stagedFileCount}
      />
      <DetailAiCommitBranchManagerModal
        branchManagerDangerText={branchManagerDangerText}
        branchManagerError={branchManagerError}
        branchManagerLoading={branchManagerLoading}
        currentBranch={currentBranch}
        currentBranchInputRef={currentBranchInputRef}
        currentManagerDeleteTarget={currentManagerDeleteTarget}
        currentManagerInput={currentManagerInput}
        localBranches={localBranches}
        mode={branchManagerMode}
        onChangeCurrentManagerDeleteTarget={setCurrentManagerDeleteTarget}
        onChangeCurrentManagerInput={setCurrentManagerInput}
        onChangeUpstreamManagerBranchName={setUpstreamManagerBranchName}
        onChangeUpstreamManagerDangerAck={setUpstreamManagerDangerAck}
        onChangeUpstreamManagerRemoteName={setUpstreamManagerRemoteName}
        onClose={() => setBranchManagerMode(null)}
        onCreateLocalBranch={() => {
          void handleCreateLocalBranch()
        }}
        onCreateRemoteBranchFromUpstream={() => {
          void handleCreateRemoteBranchFromUpstream()
        }}
        onDeleteLocalBranch={() => {
          void handleDeleteLocalBranch()
        }}
        onSetUpstream={() => {
          void handleSetUpstream()
        }}
        upstreamBranchInputRef={upstreamBranchInputRef}
        upstreamManagerBranchName={upstreamManagerBranchName}
        upstreamManagerDangerAck={upstreamManagerDangerAck}
        upstreamManagerRemoteName={upstreamManagerRemoteName}
      />
      <DetailAiCommitGitGuideModal open={gitGuideOpen} onClose={() => setGitGuideOpen(false)} runner={gitWorkflowRunner} />
      <DetailGitStatusOptimizationModal open={gitStatusOptOpen} onClose={() => setGitStatusOptOpen(false)} repoRoot={gitSnapshot?.repoRoot} />
      <DetailAiCommitOperationConfirmModal
        confirmAckPassed={!gitWorkflowRunner.pendingConfirmation?.exactMatch || workflowConfirmAck}
        confirmExactMatch={gitWorkflowRunner.pendingConfirmation?.exactMatch ?? ''}
        confirmNeedsAck={Boolean(gitWorkflowRunner.pendingConfirmation?.exactMatch)}
        onChangeConfirmAck={setWorkflowConfirmAck}
        onClose={() => {
          setWorkflowConfirmAck(false)
          gitWorkflowRunner.cancelPendingAction()
        }}
        onConfirm={() => {
          setWorkflowConfirmAck(false)
          void gitWorkflowRunner.confirmPendingConfirmation()
        }}
        open={Boolean(gitWorkflowRunner.pendingConfirmation)}
        pendingOperationLabel={gitWorkflowRunner.pendingConfirmation?.title ?? 'Git'}
        pendingOperationMessage={gitWorkflowRunner.pendingConfirmation?.message ?? ''}
        riskLevel={gitWorkflowRunner.pendingConfirmation?.riskLevel}
        title={gitWorkflowRunner.pendingConfirmation?.title}
        confirmLabel={gitWorkflowRunner.pendingConfirmation?.confirmLabel}
        cancelLabel={gitWorkflowRunner.pendingConfirmation?.cancelLabel}
        helperText={gitWorkflowRunner.pendingConfirmation?.helperText}
      />
      <DetailAiCommitCommitModal
        blockedReason={null}
        commitError={null}
        commitMessage={gitWorkflowRunner.runtimeCommitMessage}
        committing={false}
        onChangeCommitMessage={gitWorkflowRunner.setRuntimeCommitMessage}
        onClose={() => {
          gitWorkflowRunner.cancelPendingAction()
        }}
        onCommit={() => {
          if (!gitWorkflowRunner.pendingCommit) return
          void gitWorkflowRunner.confirmPendingCommit(gitWorkflowRunner.runtimeCommitMessage || gitWorkflowRunner.pendingCommit.presetMessage)
        }}
        open={Boolean(gitWorkflowRunner.pendingCommit)}
        stagedFileCount={0}
      />
    </>
  )
}

export { DetailAiCommitPanel }
