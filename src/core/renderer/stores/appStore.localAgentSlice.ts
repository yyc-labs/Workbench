import type { StateCreator } from 'zustand'
import {
  type LocalAgentApprovalRequest,
  type LocalAgentConfig,
  type LocalAgentImportResult,
  type LocalAgentImportSource,
  type LocalAgentRespondApprovalRequest,
  type LocalAgentRunDetail,
  type LocalAgentRunEvent,
  type LocalAgentRunStatus,
  type LocalAgentRunSummary,
  type LocalAgentStartRunRequest,
  type LocalAgentStartRunResult,
  type LocalAgentUndoResult,
  normalizeLocalAgentConfig,
} from '../../shared/localAgent/types'
import type { AppState } from './appStore.types'

export type LocalAgentSlice = Pick<
  AppState,
  | 'localAgentConfig'
  | 'localAgentRuns'
  | 'localAgentRunsByProjectId'
  | 'localAgentThreadTurns'
  | 'localAgentThreadKey'
  | 'localAgentApprovalByRunId'
  | 'localAgentBusyProjectId'
  | 'loadLocalAgentConfig'
  | 'saveLocalAgentConfig'
  | 'importLocalAgentModels'
  | 'loadLocalAgentRuns'
  | 'loadLocalAgentThread'
  | 'startLocalAgentRun'
  | 'cancelLocalAgentRun'
  | 'respondLocalAgentApproval'
  | 'undoLocalAgentRun'
  | 'applyLocalAgentEvent'
  | 'clearLocalAgentThread'
>

export function localAgentThreadKey(projectId: string, threadId: string): string {
  return `${projectId}:${threadId}`
}

function isFinalStatus(status: LocalAgentRunStatus): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled' || status === 'undone'
}

function patchSummary(summary: LocalAgentRunSummary, patch: Partial<LocalAgentRunSummary>): LocalAgentRunSummary {
  return { ...summary, ...patch }
}

function patchRunList(list: LocalAgentRunSummary[], runId: string, patch: Partial<LocalAgentRunSummary>): LocalAgentRunSummary[] {
  let changed = false
  const next = list.map((summary) => {
    if (summary.id !== runId) return summary
    changed = true
    return patchSummary(summary, patch)
  })
  return changed ? next : list
}

function mergeProjectRuns(allRuns: LocalAgentRunSummary[], projectId: string, projectRuns: LocalAgentRunSummary[]): LocalAgentRunSummary[] {
  return [...projectRuns, ...allRuns.filter((summary) => summary.projectId !== projectId)].sort((a, b) => b.startedAt - a.startedAt)
}

function patchThreadTurns(turns: LocalAgentRunDetail[], runId: string, patch: Partial<LocalAgentRunSummary>): LocalAgentRunDetail[] {
  let changed = false
  const next = turns.map((turn) => {
    if (turn.summary.id !== runId) return turn
    changed = true
    return { ...turn, summary: patchSummary(turn.summary, patch) }
  })
  return changed ? next : turns
}

function upsertThreadMessage(turns: LocalAgentRunDetail[], runId: string, message: LocalAgentRunDetail['messages'][number]): LocalAgentRunDetail[] {
  let changed = false
  const next = turns.map((turn) => {
    if (turn.summary.id !== runId) return turn
    changed = true
    const index = turn.messages.findIndex((item) => item.id === message.id)
    const messages = index >= 0 ? turn.messages.map((item, itemIndex) => (itemIndex === index ? message : item)) : [...turn.messages, message]
    return { ...turn, messages }
  })
  return changed ? next : turns
}

function statusPatchFromEvent(event: Extract<LocalAgentRunEvent, { kind: 'status' }>): Partial<LocalAgentRunSummary> {
  const patch: Partial<LocalAgentRunSummary> = { status: event.status }
  if (typeof event.step === 'number') patch.step = event.step
  if (event.error !== undefined) patch.error = event.error
  if (typeof event.changeCount === 'number') patch.changeCount = event.changeCount
  if (event.contextTokens !== undefined) patch.contextTokens = event.contextTokens
  if (isFinalStatus(event.status)) patch.pendingApproval = undefined
  if (isFinalStatus(event.status) && event.status !== 'undone') patch.endedAt = Date.now()
  return patch
}

export const createLocalAgentSlice: StateCreator<AppState, [], [], LocalAgentSlice> = (set, get) => ({
  localAgentConfig: normalizeLocalAgentConfig(undefined),
  localAgentRuns: [],
  localAgentRunsByProjectId: {},
  localAgentThreadTurns: [],
  localAgentThreadKey: null,
  localAgentApprovalByRunId: {},
  localAgentBusyProjectId: null,

  loadLocalAgentConfig: async () => {
    const config = await window.electronAPI.getLocalAgentConfig()
    set((state) => ({ localAgentConfig: config, config: { ...state.config, localAgent: config } }))
    return config
  },

  saveLocalAgentConfig: async (config) => {
    const saved = await window.electronAPI.saveLocalAgentConfig(config)
    set((state) => ({ localAgentConfig: saved, config: { ...state.config, localAgent: saved } }))
    return saved
  },

  importLocalAgentModels: async (source) => {
    const result = await window.electronAPI.importLocalAgentModels(source)
    set((state) => ({ localAgentConfig: result.config, config: { ...state.config, localAgent: result.config } }))
    return result
  },

  loadLocalAgentRuns: async (projectId) => {
    const runs = await window.electronAPI.listLocalAgentRuns(projectId)
    if (projectId) {
      set((state) => ({
        localAgentRunsByProjectId: { ...state.localAgentRunsByProjectId, [projectId]: runs },
        localAgentRuns: mergeProjectRuns(state.localAgentRuns, projectId, runs),
      }))
    } else {
      set({ localAgentRuns: runs })
    }
    return runs
  },

  loadLocalAgentThread: async (projectId, threadId) => {
    const turns = await window.electronAPI.getLocalAgentThread(projectId, threadId)
    set({ localAgentThreadTurns: turns, localAgentThreadKey: localAgentThreadKey(projectId, threadId) })
    return turns
  },

  startLocalAgentRun: async (request: LocalAgentStartRunRequest): Promise<LocalAgentStartRunResult> => {
    set({ localAgentBusyProjectId: request.projectId })
    try {
      const result = await window.electronAPI.startLocalAgentRun(request)
      if (result.ok) {
        await get().loadLocalAgentThread(request.projectId, result.threadId)
        void get().loadLocalAgentRuns(request.projectId)
      }
      return result
    } finally {
      set({ localAgentBusyProjectId: null })
    }
  },

  cancelLocalAgentRun: async (projectId) => {
    return await window.electronAPI.cancelLocalAgentRun(projectId)
  },

  respondLocalAgentApproval: async (request: LocalAgentRespondApprovalRequest) => {
    const ok = await window.electronAPI.respondLocalAgentApproval(request)
    if (ok) {
      set((state) => {
        const next = { ...state.localAgentApprovalByRunId }
        delete next[request.runId]
        return { localAgentApprovalByRunId: next }
      })
    }
    return ok
  },

  undoLocalAgentRun: async (projectId, runId): Promise<LocalAgentUndoResult> => {
    const result = await window.electronAPI.undoLocalAgentRun(projectId, runId)
    if (result.ok) {
      set((state) => {
        const patch: Partial<LocalAgentRunSummary> = { status: 'undone', undoneAt: Date.now() }
        return {
          localAgentThreadTurns: patchThreadTurns(state.localAgentThreadTurns, runId, patch),
          localAgentRuns: patchRunList(state.localAgentRuns, runId, patch),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [projectId]: patchRunList(state.localAgentRunsByProjectId[projectId] ?? [], runId, patch),
          },
        }
      })
    }
    return result
  },

  applyLocalAgentEvent: (event) => {
    set((state) => {
      const threadProjectId = state.localAgentThreadTurns[0]?.summary.projectId ?? null
      const threadMatches = threadProjectId === event.projectId

      if (event.kind === 'status') {
        const patch = statusPatchFromEvent(event)
        const nextApprovals = { ...state.localAgentApprovalByRunId }
        if (isFinalStatus(event.status)) delete nextApprovals[event.runId]
        return {
          localAgentRuns: patchRunList(state.localAgentRuns, event.runId, patch),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [event.projectId]: patchRunList(state.localAgentRunsByProjectId[event.projectId] ?? [], event.runId, patch),
          },
          localAgentThreadTurns: threadMatches ? patchThreadTurns(state.localAgentThreadTurns, event.runId, patch) : state.localAgentThreadTurns,
          localAgentApprovalByRunId: nextApprovals,
        }
      }

      if (event.kind === 'message') {
        return {
          localAgentThreadTurns: threadMatches ? upsertThreadMessage(state.localAgentThreadTurns, event.runId, event.message) : state.localAgentThreadTurns,
        }
      }

      if (event.kind === 'approval') {
        const approval: LocalAgentApprovalRequest = event.approval
        const patch: Partial<LocalAgentRunSummary> = { status: 'waiting-approval' }
        return {
          localAgentApprovalByRunId: { ...state.localAgentApprovalByRunId, [event.runId]: approval },
          localAgentRuns: patchRunList(state.localAgentRuns, event.runId, patch),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [event.projectId]: patchRunList(state.localAgentRunsByProjectId[event.projectId] ?? [], event.runId, patch),
          },
          localAgentThreadTurns: threadMatches ? patchThreadTurns(state.localAgentThreadTurns, event.runId, patch) : state.localAgentThreadTurns,
        }
      }

      const nextApprovals = { ...state.localAgentApprovalByRunId }
      delete nextApprovals[event.runId]
      return { localAgentApprovalByRunId: nextApprovals }
    })
  },

  clearLocalAgentThread: () => set({ localAgentThreadTurns: [], localAgentThreadKey: null }),
})
