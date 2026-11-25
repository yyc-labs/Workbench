import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AiCommitLogEntry } from './detail.aiCommitPanel.types'
import type { AiCommitStatus, AiFlowNode, AiStepState, GitOperationResult } from './detail.types'
import type { GitWorkflowRunState, PersistedGitWorkflowGraph } from './gitWorkflow.types'

const MAX_LOG_ENTRIES = 200

/** 仅应用会话内保留的日志流：不落盘，但页面卸载/重挂载后仍在。 */
const aiFeedByProject = new Map<string, AiCommitLogEntry[]>()

let logEntrySeq = 0
function nextLogEntryId(): string {
  logEntrySeq += 1
  return `log-${Date.now()}-${logEntrySeq}`
}

function isWorkflowRunActive(status: GitWorkflowRunState['status']): boolean {
  return status === 'validating' || status === 'running' || status === 'waiting-for-input' || status === 'waiting-for-confirmation'
}

function isWorkflowRunFinished(status: GitWorkflowRunState['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'paused'
}

type UseAiCommitLogFeedOptions = {
  projectId: string
  aiCommitStatus: AiCommitStatus
  aiCommitStatusResolved: boolean
  aiRawText: string
  flowNodes: AiFlowNode[]
  workflowGraph: PersistedGitWorkflowGraph
  workflowRunState: GitWorkflowRunState
}

export function useAiCommitLogFeed({ projectId, aiCommitStatus, aiCommitStatusResolved, aiRawText, flowNodes, workflowGraph, workflowRunState }: UseAiCommitLogFeedOptions): {
  entries: AiCommitLogEntry[]
  appendGitOpEntry: (result: GitOperationResult) => void
} {
  const projectIdRef = useRef(projectId)
  const [entries, setEntries] = useState<AiCommitLogEntry[]>(() => aiFeedByProject.get(projectId) ?? [])
  const aiEntryIdRef = useRef<string | null>(null)
  const aiRestoreHandledRef = useRef(false)
  const workflowEntryIdRef = useRef<string | null>(null)

  const updateEntries = useCallback((updater: (prev: AiCommitLogEntry[]) => AiCommitLogEntry[]) => {
    setEntries((prev) => {
      const next = updater(prev)
      aiFeedByProject.set(projectIdRef.current, next)
      return next
    })
  }, [])

  useEffect(() => {
    if (projectIdRef.current === projectId) return
    projectIdRef.current = projectId
    aiEntryIdRef.current = null
    aiRestoreHandledRef.current = false
    workflowEntryIdRef.current = null
    setEntries(aiFeedByProject.get(projectId) ?? [])
  }, [projectId])

  const aiSteps = useMemo<AiStepState[]>(() => flowNodes.map((node) => node.data), [flowNodes])

  useEffect(() => {
    if (!aiCommitStatusResolved) return

    if (aiCommitStatus === 'running') {
      let entryId = aiEntryIdRef.current
      if (!entryId) {
        // 页面重挂载时接管会话中仍在运行的条目，避免重复追加。
        const stored = aiFeedByProject.get(projectIdRef.current) ?? []
        const runningEntry = [...stored].reverse().find((entry) => entry.kind === 'ai-commit' && entry.status === 'running')
        entryId = runningEntry?.id ?? nextLogEntryId()
        aiEntryIdRef.current = entryId
        if (!runningEntry) {
          const id = entryId
          const entry: AiCommitLogEntry = { id, kind: 'ai-commit', startedAt: Date.now(), status: 'running', steps: aiSteps, rawText: aiRawText }
          updateEntries((prev) => [...prev, entry].slice(-MAX_LOG_ENTRIES))
          return
        }
      }
      const id = entryId
      updateEntries((prev) => prev.map((entry) => (entry.id === id && entry.kind === 'ai-commit' ? { ...entry, status: 'running', steps: aiSteps, rawText: aiRawText } : entry)))
      return
    }

    const activeEntryId = aiEntryIdRef.current
    if (activeEntryId) {
      aiEntryIdRef.current = null
      aiRestoreHandledRef.current = true
      updateEntries((prev) => prev.map((entry) => (entry.id === activeEntryId && entry.kind === 'ai-commit' ? { ...entry, status: aiCommitStatus, steps: aiSteps, rawText: aiRawText } : entry)))
      return
    }

    if (aiRestoreHandledRef.current) return
    aiRestoreHandledRef.current = true
    if (!aiRawText.trim()) return
    if (aiCommitStatus !== 'success' && aiCommitStatus !== 'error') return
    updateEntries((prev) => {
      // 已展示过同一份输出（页面重挂载）时不再追加；不同 run 的持久化结果仍补一条。
      const lastAiEntry = [...prev].reverse().find((entry) => entry.kind === 'ai-commit')
      if (lastAiEntry && lastAiEntry.rawText === aiRawText) return prev
      const entry: AiCommitLogEntry = { id: nextLogEntryId(), kind: 'ai-commit', startedAt: Date.now(), status: aiCommitStatus, steps: aiSteps, rawText: aiRawText }
      return [...prev, entry].slice(-MAX_LOG_ENTRIES)
    })
  }, [aiCommitStatus, aiCommitStatusResolved, aiRawText, aiSteps, updateEntries])

  useEffect(() => {
    const status = workflowRunState.status
    if (isWorkflowRunActive(status)) {
      let entryId = workflowEntryIdRef.current
      if (!entryId) {
        const stored = aiFeedByProject.get(projectIdRef.current) ?? []
        const activeEntry = [...stored].reverse().find((entry) => entry.kind === 'workflow' && isWorkflowRunActive(entry.status))
        entryId = activeEntry?.id ?? nextLogEntryId()
        workflowEntryIdRef.current = entryId
      }
      const id = entryId
      updateEntries((prev) => {
        const index = prev.findIndex((entry) => entry.id === id)
        const entry: AiCommitLogEntry = { id, kind: 'workflow', startedAt: index >= 0 ? prev[index].startedAt : Date.now(), status, graph: workflowGraph, runState: workflowRunState }
        return index >= 0 ? prev.map((item, itemIndex) => (itemIndex === index ? entry : item)) : [...prev, entry].slice(-MAX_LOG_ENTRIES)
      })
      return
    }

    if (!isWorkflowRunFinished(status)) return
    const finishedId = workflowEntryIdRef.current
    if (!finishedId) return
    workflowEntryIdRef.current = null
    updateEntries((prev) => {
      const index = prev.findIndex((entry) => entry.id === finishedId)
      if (index < 0) return prev
      const entry: AiCommitLogEntry = { id: finishedId, kind: 'workflow', startedAt: prev[index].startedAt, status, graph: workflowGraph, runState: workflowRunState }
      return prev.map((item, itemIndex) => (itemIndex === index ? entry : item))
    })
  }, [workflowGraph, workflowRunState, updateEntries])

  const appendGitOpEntry = useCallback(
    (result: GitOperationResult) => {
      const entry: AiCommitLogEntry = { id: nextLogEntryId(), kind: 'git-op', startedAt: result.checkedAt || Date.now(), result }
      updateEntries((prev) => [...prev, entry].slice(-MAX_LOG_ENTRIES))
    },
    [updateEntries],
  )

  return { entries, appendGitOpEntry }
}
