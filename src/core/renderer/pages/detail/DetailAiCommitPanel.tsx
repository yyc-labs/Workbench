import { Archive, Files, GitBranch, ListTree, Loader2, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { type Dispatch, type MutableRefObject, type MouseEvent as ReactMouseEvent, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AiCommitUndoState } from '../../../shared/types'
import { CollapsedSidebarCard } from '../../components/project-sidebar/CollapsedSidebarCard'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { SidebarRailButton } from '../../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { toast } from '../../components/ui/toast'
import { useComponentGapFlush } from '../../hooks/useComponentGapFlush'
import { useI18n } from '../../i18n'
import { DetailAiCommitActionRow } from './DetailAiCommitActionRow'
import { DetailAiCommitBranchCommitCard } from './DetailAiCommitBranchCommitCard'
import { DetailAiCommitBranchManagerModal } from './DetailAiCommitBranchManagerModal'
import { DetailAiCommitChrome } from './DetailAiCommitChrome'
import { DetailAiCommitCommitModal } from './DetailAiCommitCommitModal'
import { CHANGE_CLASS, CHANGE_LETTER, DetailAiCommitFileTreePanel } from './DetailAiCommitFileTreePanel'
import { DetailAiCommitGitGuideModal } from './DetailAiCommitGitGuideModal'
import { DetailAiCommitMessageModal } from './DetailAiCommitMessageModal'
import { DetailAiCommitMiddleColumn } from './DetailAiCommitMiddleColumn'
import { DetailAiCommitOperationConfirmModal } from './DetailAiCommitOperationConfirmModal'
import { DetailAiCommitRightRail } from './DetailAiCommitRightRail'
import { DetailAiCommitStashCard } from './DetailAiCommitStashCard'
import { DetailGitDiffContent, type DetailGitDiffContentHandle } from './DetailGitDiffContent'
import { DetailGitDiffStructureCard } from './DetailGitDiffStructureCard'
import { DetailGitProjectConfigCard } from './DetailGitProjectConfigCard'
import { DetailGitStatusOptimizationModal } from './DetailGitStatusOptimizationModal'
import type { AiCommitPreflightItem, IndexedBranchCandidate, OperationConfirmState } from './detail.aiCommitPanel.types'
import { buildCommitHistoryDisplayItems } from './detail.commitHistory'
import { computeOperationState, getGitOperationItems, type OperationCardState, type PanelGitOperationKind } from './detail.gitOperations'
import type { AiCommitStatus, AiFlowNode, DetailGitRepositorySummary, DetailGitSnapshot, GitOperationKind, GitOperationResult, GitSetFileStageResult } from './detail.types'
import { beginGitTraceTiming, endGitTraceTiming } from './gitTrace'
import { useAiCommitLogFeed } from './useAiCommitLogFeed'
import { useCommitHistoryFeed } from './useCommitHistoryFeed'
import { useDetailBranchManagerState } from './useDetailBranchManagerState'
import { useDetailGitDiffState } from './useDetailGitDiffState'
import { useGitWorkflowRunner } from './useGitWorkflowRunner'

type DetailAiCommitPanelProps = {
  projectId: string
  activePane?: 'code' | 'aicommit'
  flowNodes: AiFlowNode[]
  aiRawText: string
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
  expandedCommitHashes: ReadonlySet<string>
  setExpandedCommitHashes: Dispatch<SetStateAction<Set<string>>>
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
  aiCommitStatusResolved: boolean
  /** 复制本次通道真正会用的提示词（脚本/Agent 两通道同源）；不提供则不显示入口。 */
  onCopyCommitPrompt?: () => Promise<boolean>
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
  flowNodes,
  aiRawText,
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
  expandedCommitHashes,
  setExpandedCommitHashes,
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
  aiCommitStatusResolved,
  onCopyCommitPrompt,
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
  const [runningOperation, setRunningOperation] = useState<GitOperationKind | null>(null)
  const [mergeTarget, setMergeTarget] = useState('')
  const [mergeSearchValue, setMergeSearchValue] = useState('')
  const [operationConfirmAck, setOperationConfirmAck] = useState(false)
  const [operationConfirm, setOperationConfirm] = useState<OperationConfirmState>(null)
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
  const [reuseCommitTitle, setReuseCommitTitle] = useState('')
  const [workflowConfirmAck, setWorkflowConfirmAck] = useState(false)
  const [lastDiffFilePath, setLastDiffFilePath] = useState<string | null>(null)
  const [structureActiveIndex, setStructureActiveIndex] = useState<number | null>(null)
  const diffContentRef = useRef<DetailGitDiffContentHandle | null>(null)
  const commitTreeColRef = useRef<HTMLDivElement | null>(null)
  const rightSideColRef = useRef<HTMLDivElement | null>(null)
  const { collapsed: isCommitTreeCollapsed, setCollapsed: setIsCommitTreeCollapsed, width: commitTreeWidth, isResizing: isCommitTreeResizing, railWidth, startResize } = useProjectSidebar({ pane: 'aicommit', defaultWidth: 300, minWidth: 240, maxWidth: 520, minRestWidth: 700 })
  const { width: rightSideWidth, isResizing: isRightSideResizing, startResize: startRightSideResizeRaw } = useProjectSidebar({ pane: 'aicommit-right', side: 'right', defaultWidth: 340, minWidth: 240, maxWidth: 520, minRestWidth: 520, gestureToggle: false })
  const isFlushLayout = useComponentGapFlush()
  // 折叠轨卡片锚点：变更文件树收起后由轨道按钮唤出（内容与展开态同源）。
  const [commitTreeCardAnchor, setCommitTreeCardAnchor] = useState<HTMLElement | null>(null)
  const toggleCommitTreeCard = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setCommitTreeCardAnchor((current) => (current === anchor ? null : anchor))
  }
  const startCommitTreeResize = (event: React.PointerEvent<HTMLElement>) => {
    const el = commitTreeColRef.current
    if (!el) return
    startResize(event, {
      measure: () => el.getBoundingClientRect().width,
      apply: (width) => {
        el.style.width = `${width}px`
      },
    })
  }
  const startRightSideResize = (event: React.PointerEvent<HTMLElement>) => {
    const el = rightSideColRef.current
    if (!el) return
    startRightSideResizeRaw(event, {
      measure: () => el.getBoundingClientRect().width,
      apply: (width) => {
        el.style.width = `${width}px`
      },
    })
  }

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
  const showBranchRemoteLoading = isGitSnapshotChecking || runningOperation === 'switch'
  const {
    commits: historyCommits,
    hasMore: hasMoreCommits,
    loadingMore: loadingMoreCommits,
    loadMore: loadMoreCommits,
  } = useCommitHistoryFeed({
    repoRoot: gitSnapshot?.repoRoot ?? '',
    snapshotCommits: recentCommits,
    snapshotCheckedAt: gitSnapshot?.checkedAt ?? 0,
    disabled: !gitSnapshot?.isGitRepository || isGitSnapshotChecking,
  })
  const lookupCommitSubject = (hash?: string) => {
    const hit = hash ? historyCommits.find((item) => item.hash === hash || (item.hash.length >= 7 && hash.startsWith(item.hash))) : undefined
    return hit?.subject ?? historyCommits[0]?.subject ?? ''
  }
  const commitHistoryItems = useMemo(
    () =>
      buildCommitHistoryDisplayItems(historyCommits, {
        localHead: branch?.oid,
        upstreamHead: branch?.upstreamOid,
        hasUpstream: Boolean(branch?.upstream),
        upstreamGone: branch?.upstreamGone ?? false,
        branchAhead: branch?.ahead ?? 0,
        branchBehind: branch?.behind ?? 0,
      }),
    [historyCommits, branch?.oid, branch?.upstreamOid, branch?.upstream, branch?.upstreamGone, branch?.ahead, branch?.behind],
  )
  // light 快照不带 recentCommits，full 快照要等 idle 后才到；这段窗口沿用已有提交，
  // 只有确实无历史可显示时才继续保留骨架，避免先闪一下“暂无提交”。
  const showCommitHistoryLoading = isGitSnapshotChecking || (gitSnapshot?.snapshotKind === 'light' && !gitSnapshotError && commitHistoryItems.length === 0)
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
  const appendOperationLogRef = useRef<(result: GitOperationResult) => void>(() => {})
  const appendOperationLog = useCallback((result: GitOperationResult) => {
    appendOperationLogRef.current(result)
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

  const { entries: logEntries, appendGitOpEntry } = useAiCommitLogFeed({
    projectId,
    aiCommitStatus,
    aiCommitStatusResolved,
    aiRawText,
    flowNodes,
    workflowGraph: gitWorkflowRunner.graph,
    workflowRunState: gitWorkflowRunner.runState,
  })

  useEffect(() => {
    appendOperationLogRef.current = appendGitOpEntry
  }, [appendGitOpEntry])

  // 日志流一出现新条目（AI 提交/Git 流程/Git 操作）就自动收起 diff 编辑器；用户焦点在编辑器内或正在处理冲突文件时不打断。
  const lastLoggedEntryRef = useRef<{ projectId: string; id: string | null } | null>(null)
  useEffect(() => {
    const latestId = logEntries.length > 0 ? logEntries[logEntries.length - 1].id : null
    const baseline = lastLoggedEntryRef.current
    lastLoggedEntryRef.current = { projectId, id: latestId }
    if (!baseline || baseline.projectId !== projectId) return
    if (baseline.id === latestId) return
    if (!diffViewOpen) return
    if (activeDiffFile?.scope === 'conflicted') return
    if (document.activeElement?.closest('[data-git-diff-view]')) return
    handleDiffViewClose()
  }, [activeDiffFile, diffViewOpen, handleDiffViewClose, logEntries, projectId])

  const handleRunWorkflowFromBranchIcon = useCallback(() => {
    void gitWorkflowRunner.startWorkflow().then((started) => {
      if (!started) toast.warning(t('detail.gitWorkflowRunFromBranchFailed'))
    })
  }, [gitWorkflowRunner, t])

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
    if (activePane === 'aicommit') return
    setCommitUndo(null)
    setCommitUndoRemainingMs(0)
    setReuseCommitTitle('')
    setLastDiffFilePath(null)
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
    try {
      // 批量 IPC：一次失效 + 预检 + 合并 git 命令，替代逐文件 setGitFileStage 的 N 套子进程。
      const result = await window.electronAPI.setGitFilesStage({
        repoRoot: gitSnapshot.repoRoot,
        filePaths: files.map((file) => file.path),
        stage,
      })
      if (!result.ok) {
        setFileActionError(result.failedCount > 0 ? t('detail.gitFilesStageFailed', { count: result.failedCount }) : result.error || result.output || t('detail.gitFileStageFailed'))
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

  const commitStagedChanges = async (): Promise<boolean> => {
    const message = commitMessage.trim()
    if (!gitSnapshot || commitPending || commitBlockedReason || !message) return false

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
        return true
      }
      setCommitError(result.error || result.output || t('detail.gitCommitFailed'))
      return false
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
      return false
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

  /** 失败接管：把日志里选中的提交信息填进提交弹窗，走手动提交暂存文件。 */
  const handleUseRescueMessage = useCallback((message: string) => {
    setCommitError(null)
    setCommitMessage(message)
    setCommitModalOpen(true)
  }, [])

  const handleOpenDiffForFile = useCallback(
    (filePath: string) => {
      if (!changedFilesMap.has(filePath)) return
      setFileActionError(null)
      setLastDiffFilePath(filePath)
      openDiffViewForFile(filePath)
    },
    [changedFilesMap, openDiffViewForFile],
  )

  useEffect(() => {
    setStructureActiveIndex(null)
  }, [activeDiffFilePath])

  // Esc 收起 diff 编辑器；冲突文件（可能有未保存草稿）或弹窗/浮层在消费 Esc 时不响应。
  useEffect(() => {
    if (!diffViewOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (activeDiffFile?.scope === 'conflicted') return
      if (document.querySelector('[role="dialog"]')) return
      handleDiffViewClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [activeDiffFile, diffViewOpen, handleDiffViewClose])

  const requestGitOperation = (operation: PanelGitOperationKind) => {
    const state = operationStates[operation]
    if (state.disabled || !gitSnapshot) return

    const message =
      operation === 'merge'
        ? t('detail.operationConfirmMergeMessage', { targetBranch: mergeTarget, currentBranch })
        : operation === 'switch'
          ? t('detail.operationConfirmSwitchMessage', { targetBranch: mergeTarget })
          : operation === 'pull'
            ? t('detail.operationConfirmPullMessage', { currentBranch })
            : operation === 'push'
              ? t('detail.operationConfirmPushMessage', { currentBranch })
              : t('detail.operationConfirmFetchMessage')

    const helperText = operation === 'switch' && hasWorkingTreeChanges ? t('detail.operationConfirmSwitchDirtyHelper') : undefined

    setOperationConfirm({
      operation,
      message,
      ...(helperText ? { helperText } : {}),
      riskLevel: operation === 'switch' ? 'high' : 'normal',
      requireExactMatch: operation === 'switch' ? mergeTarget : undefined,
    })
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
      riskLevel: 'normal',
    })
  }

  const runUndoCommit = async () => {
    if (!commitUndo || commitUndoRunning || !gitSnapshot) return
    const traceStartedAt = beginGitTraceTiming()
    const reuseSubject = lookupCommitSubject(commitUndo.expectedHead)
    setCommitUndoRunning(true)
    try {
      const result = await window.electronAPI.runGitOperation({ repoRoot: commitUndo.repoRoot, operation: 'undo-commit', expectedHead: commitUndo.expectedHead })
      appendOperationLog(result)
      if (result.ok) {
        setCommitUndo(null)
        if (reuseSubject) setReuseCommitTitle(reuseSubject)
      }
    } catch (error) {
      const output = error instanceof Error ? error.message : String(error)
      appendOperationLog({ repoRoot: commitUndo.repoRoot, operation: 'undo-commit', ok: false, checkedAt: Date.now(), command: '', output, exitCode: null, error: output })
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

  const runGitOperation = async (operation: PanelGitOperationKind) => {
    const state = operationStates[operation]
    if (state.disabled || !gitSnapshot) return

    const traceStartedAt = beginGitTraceTiming()
    setRunningOperation(operation)
    try {
      const result = await window.electronAPI.runGitOperation({
        repoRoot: gitSnapshot.repoRoot,
        operation,
        targetBranch: operation === 'merge' || operation === 'switch' ? mergeTarget : undefined,
      })
      appendOperationLog(result)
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
      appendOperationLog(failedResult)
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

  const projectConfigCard = <DetailGitProjectConfigCard enabled={Boolean(gitSnapshot?.isGitRepository)} repoRoot={gitSnapshot?.repoRoot ?? ''} />
  const stashCard = <DetailAiCommitStashCard busy={Boolean(runningOperation) || commitPending} enabled={Boolean(gitSnapshot?.isGitRepository)} hasStash={hasStash} onOperationResult={appendGitOpEntry} onRefreshGitSnapshot={onRefreshGitSnapshot} repoRoot={gitSnapshot?.repoRoot ?? ''} />
  const structureCard = (
    <DetailGitDiffStructureCard
      filePath={activeDiffFile?.path ?? ''}
      isConflict={activeDiffFile?.scope === 'conflicted'}
      diffContent={diffContent}
      conflictContent={conflictData?.workingTreeContent ?? ''}
      loading={diffLoading || conflictLoading}
      activeIndex={structureActiveIndex}
      onJump={(target) => {
        if (target.kind === 'conflict') diffContentRef.current?.scrollToConflictBlock(target.blockIndex)
        else diffContentRef.current?.scrollToSourceRow(target.rowIndex)
      }}
    />
  )
  const branchCommitCard = (
    <DetailAiCommitBranchCommitCard
      actionRow={
        <DetailAiCommitActionRow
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
          commitBlockedReason={commitBlockedReason}
          commitPending={commitPending}
          commitUndoRunning={commitUndoRunning}
          isAiEnabled={isAiEnabled}
          onCancel={onCancelAiCommit}
          onContextMenu={onAiAutoCommitContextMenu}
          onOpenCommit={() => setCommitModalOpen(true)}
          onRun={onAiAutoCommit}
          onUndo={() => {
            void requestUndoAiCommit()
          }}
          stagedFileCount={stagedFileCount}
        />
      }
      branchAhead={branchAhead}
      branchBehind={branchBehind}
      currentBranch={currentBranch}
      detached={branch?.detached ?? false}
      hasUpstream={hasUpstream}
      loading={showBranchRemoteLoading}
      localMergeCandidates={localMergeCandidates}
      mergeSearchValue={mergeSearchValue}
      mergeTarget={mergeTarget}
      onChangeMergeSearchValue={setMergeSearchValue}
      onOpenCurrentBranchManager={() => setBranchManagerMode('current')}
      onOpenGitGuide={() => setGitGuideOpen(true)}
      onOpenUpstreamManager={() => setBranchManagerMode('upstream')}
      onRequestGitOperation={requestGitOperation}
      onRunWorkflow={handleRunWorkflowFromBranchIcon}
      onSelectMergeTarget={setMergeTarget}
      operationStates={operationStates}
      remoteMergeCandidates={remoteMergeCandidates}
      runningOperation={runningOperation}
      undoBanner={
        commitUndo ? (
          <div className="flex items-center gap-2 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 px-2.5 py-1">
            <span className="min-w-0 flex-1 truncate text-[10.5px] text-[color:var(--color-muted-foreground)]" title={t('detail.gitUndoCommitHint')}>
              {t('detail.gitUndoCommitHint')}
            </span>
            <button
              type="button"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[10.5px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
              disabled={commitUndoRunning}
              onClick={requestUndoCommit}
              title={t('detail.gitUndoCommitHint')}
            >
              {commitUndoRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
              {t('detail.gitOpUndoCommit')} {Math.ceil(commitUndoRemainingMs / 1000)}s
            </button>
          </div>
        ) : null
      }
      upstreamBranch={upstreamBranch}
      upstreamGone={branch?.upstreamGone ?? false}
    />
  )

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
      {commitTreeCardAnchor && isCommitTreeCollapsed && activePane === 'aicommit' && (
        <CollapsedSidebarCard
          anchorElement={commitTreeCardAnchor}
          railWidth={railWidth}
          side="left"
          title={t('detail.workingTreeTitle')}
          width={320}
          maxHeight={560}
          expandLabel={t('common.sidebar.expand')}
          onExpand={() => {
            setIsCommitTreeCollapsed(false)
            setCommitTreeCardAnchor(null)
          }}
          onClose={() => setCommitTreeCardAnchor(null)}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px]">
            <DetailAiCommitFileTreePanel
              activeFilePath={diffViewOpen ? activeDiffFilePath : null}
              bulkStageAction={bulkStageAction}
              changedFileCount={changedFileCount}
              changedFiles={changedFiles}
              changedFilesSuppressed={changedFilesSuppressed}
              conflictedCount={conflictedCount}
              fileActionError={fileActionError}
              gitSnapshotLoading={isGitSnapshotChecking}
              lastViewedFilePath={lastDiffFilePath}
              onRefresh={onRefreshGitSnapshot}
              onSelectFile={handleOpenDiffForFile}
              onSetAllFilesStaged={setAllFilesStaged}
              onSetFileStaged={setFileStaged}
              projectId={projectId}
              repoRoot={gitSnapshot?.repoRoot ?? ''}
              stagingFilePath={stagingFilePath}
            />
          </div>
        </CollapsedSidebarCard>
      )}
      <div className={`project-flush relative flex h-full min-h-0 min-w-0 flex-col${isFlushLayout ? ' is-flush' : ''}`} style={{ contain: 'layout paint', isolation: 'isolate' }}>
        <div className="flex h-full min-h-0 flex-col gap-[var(--component-gap)]">
          <section className={`flex min-h-0 flex-1 gap-[var(--component-gap)] overflow-hidden${isFlushLayout ? ' is-flush-gap' : ''}`}>
            {isCommitTreeCollapsed ? (
              <CollapsedSidebarRail className="w-10 shrink-0" expandLabel={t('common.sidebar.expand')} onExpand={() => setIsCommitTreeCollapsed(false)} visible={activePane === 'aicommit'}>
                <SidebarRailItem label={t('detail.workingTreeTitle')} active={commitTreeCardAnchor !== null} onClick={toggleCommitTreeCard}>
                  <Files className="h-3.5 w-3.5" strokeWidth={1.8} />
                </SidebarRailItem>
                {changedFiles.slice(0, 10).map((file) => (
                  <SidebarRailItem
                    key={file.path}
                    label={`${CHANGE_LETTER[file.kind]} ${file.path}`}
                    active={diffViewOpen && activeDiffFilePath === file.path}
                    onClick={() => {
                      handleOpenDiffForFile(file.path)
                    }}
                    className={CHANGE_CLASS[file.kind]}
                  >
                    {CHANGE_LETTER[file.kind]}
                  </SidebarRailItem>
                ))}
              </CollapsedSidebarRail>
            ) : (
              <div ref={commitTreeColRef} className="relative flex min-h-0 w-[min(320px,25%)] min-w-[240px] shrink-0 flex-col" style={commitTreeWidth ? { width: commitTreeWidth } : undefined}>
                <DetailAiCommitFileTreePanel
                  activeFilePath={diffViewOpen ? activeDiffFilePath : null}
                  bulkStageAction={bulkStageAction}
                  changedFileCount={changedFileCount}
                  changedFiles={changedFiles}
                  changedFilesSuppressed={changedFilesSuppressed}
                  conflictedCount={conflictedCount}
                  fileActionError={fileActionError}
                  gitSnapshotLoading={isGitSnapshotChecking}
                  lastViewedFilePath={lastDiffFilePath}
                  onRefresh={onRefreshGitSnapshot}
                  onSelectFile={handleOpenDiffForFile}
                  onSetAllFilesStaged={setAllFilesStaged}
                  onSetFileStaged={setFileStaged}
                  projectId={projectId}
                  repoRoot={gitSnapshot?.repoRoot ?? ''}
                  stagingFilePath={stagingFilePath}
                />
                {isFlushLayout ? (
                  <div className="absolute inset-y-0 right-0 z-20 flex">
                    <SidebarEdgeDivider isResizing={isCommitTreeResizing} onToggleCollapsed={() => setIsCommitTreeCollapsed(true)} onStartResize={startCommitTreeResize} />
                  </div>
                ) : (
                  <SidebarRailButton
                    side="left"
                    collapsed={false}
                    onClick={() => setIsCommitTreeCollapsed(true)}
                    onLongPress={startCommitTreeResize}
                    resizing={isCommitTreeResizing}
                    longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                    className="absolute -right-5 top-1/2 z-20 -translate-y-1/2"
                    ariaLabel={t('common.sidebar.collapse')}
                  />
                )}
              </div>
            )}

            {diffViewOpen && activeDiffFile ? (
              <>
                <DetailGitDiffContent
                  ref={diffContentRef}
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
                  onActiveChangeIndexChange={setStructureActiveIndex}
                  onClose={handleDiffViewClose}
                  onLoadConflict={handleLoadConflict}
                  onSaveConflict={handleSaveConflict}
                />
                <DetailAiCommitRightRail
                  visible={activePane === 'aicommit'}
                  aiCommitBlockedReason={aiCommitBlockedReason}
                  aiCommitCanceling={aiCommitCanceling}
                  aiCommitStatus={aiCommitStatus}
                  aiCommitUndoAuthActive={aiCommitUndoAuthActive}
                  aiCommitUndoAvailable={aiCommitUndoAvailable}
                  aiCommitUndoRunning={aiCommitUndoRunning}
                  buttonRef={aiAutoCommitButtonRef}
                  commitBlockedReason={commitBlockedReason}
                  commitPending={commitPending}
                  commitUndoRunning={commitUndoRunning}
                  isAiEnabled={isAiEnabled}
                  onCancel={onCancelAiCommit}
                  onContextMenu={onAiAutoCommitContextMenu}
                  onOpenCommit={() => setCommitModalOpen(true)}
                  onRun={onAiAutoCommit}
                  onUndo={() => {
                    void requestUndoAiCommit()
                  }}
                  sections={[
                    { id: 'config', icon: SlidersHorizontal, title: t('detail.gitConfigTitle'), railLabel: t('detail.rail.config'), content: projectConfigCard },
                    { id: 'branch', icon: GitBranch, title: currentBranch, railLabel: t('detail.rail.branch'), content: branchCommitCard },
                    { id: 'stash', icon: Archive, title: t('detail.stashListTitle'), railLabel: t('detail.rail.stash'), content: stashCard },
                    { id: 'structure', icon: ListTree, title: t('detail.diffStructureTitle'), railLabel: t('detail.rail.structure'), content: structureCard, dismissOnContentClick: true },
                  ]}
                />
              </>
            ) : (
              <>
                <DetailAiCommitMiddleColumn
                  expandedCommitHashes={expandedCommitHashes}
                  aiCommitBlockedReason={aiCommitBlockedReason}
                  aiCommitStatus={aiCommitStatus}
                  aiCommitStatusText={statusText}
                  aiCommitUndoError={aiCommitUndoError}
                  aiCommitUndoGraceActive={aiCommitUndoGraceActive}
                  aiCommitUndoGraceRemainingSeconds={aiCommitUndoGraceRemainingSeconds}
                  commitHistoryItems={commitHistoryItems}
                  gitErrors={gitErrorMessages}
                  hasMoreCommits={hasMoreCommits}
                  loadingMoreCommits={loadingMoreCommits}
                  onLoadMoreCommits={loadMoreCommits}
                  logEntries={logEntries}
                  onUseCommitMessage={handleUseRescueMessage}
                  onCopyCommitPrompt={onCopyCommitPrompt}
                  preflightItems={preflightItems}
                  setExpandedCommitHashes={setExpandedCommitHashes}
                  showCommitHistoryLoading={showCommitHistoryLoading}
                />
                <div ref={rightSideColRef} className={`project-flush-side project-flush-divide relative flex h-full min-h-0 w-[min(340px,27%)] min-w-[280px] shrink-0 flex-col gap-3 overflow-y-auto pb-1${isFlushLayout ? ' is-flush-gap' : ''}`} style={rightSideWidth ? { width: rightSideWidth } : undefined}>
                  <div className="absolute inset-y-0 left-0 z-20 flex">
                    <SidebarEdgeDivider isResizing={isRightSideResizing} onStartResize={startRightSideResize} />
                  </div>
                  {projectConfigCard}
                  {branchCommitCard}
                  {stashCard}
                </div>
              </>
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
            const reuseSubject = lookupCommitSubject(aiCommitUndo?.afterHead)
            if (reuseSubject) setReuseCommitTitle(reuseSubject)
            void onUndoAiCommit()
            return
          }
          if (pendingOperation === 'undo-commit') {
            void runUndoCommit()
            return
          }
          void runGitOperation(pendingOperation)
        }}
        open={Boolean(operationConfirm)}
        pendingOperationLabel={pendingOperationLabel}
        pendingOperationMessage={pendingOperationMessage}
        riskLevel={operationConfirm?.riskLevel}
        title={pendingOperationTitle}
        confirmLabel={pendingOperationConfirmLabel}
        cancelLabel={pendingOperationCancelLabel}
        helperText={pendingOperationHelperText}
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
      <DetailAiCommitMessageModal
        blockedReason={commitBlockedReason}
        commitError={commitError}
        commitMessage={commitMessage}
        committing={commitPending}
        onChangeCommitMessage={setCommitMessage}
        onClose={() => setCommitModalOpen(false)}
        onCommit={() => {
          void (async () => {
            const ok = await commitStagedChanges()
            if (ok) setCommitModalOpen(false)
          })()
        }}
        open={commitModalOpen}
        stagedFileCount={stagedFileCount}
        onCopyPrompt={onCopyCommitPrompt}
        reuseTitle={reuseCommitTitle}
        onInsertReuseTitle={() => {
          if (!reuseCommitTitle) return
          setCommitMessage((prev) => {
            const trimmed = prev.trim()
            if (!trimmed) return reuseCommitTitle
            if (trimmed.includes(reuseCommitTitle)) return prev
            return `${reuseCommitTitle}\n\n${prev}`
          })
        }}
      />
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
