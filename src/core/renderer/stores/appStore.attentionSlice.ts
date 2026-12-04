import type { StateCreator } from 'zustand'
import type { AppState } from './appStore.types'

export type AttentionSlice = Pick<AppState, 'agentUnreadRunsByThread' | 'markAgentRunUnread' | 'clearAgentUnreadThread' | 'pendingAgentOpenThread' | 'requestAgentOpenThread' | 'consumeAgentOpenThread'>

/**
 * 任务栏角标的「看过就扣」状态：完成事件按会话收纳未读 runId，
 * 打开该会话时整体清空；审批/提问的待处理数量直接取 approvalRequests。
 */
export const createAttentionSlice: StateCreator<AppState, [], [], AttentionSlice> = (set, get) => ({
  agentUnreadRunsByThread: {},
  pendingAgentOpenThread: null,

  markAgentRunUnread: (threadKey, runId) => {
    set((state) => {
      const list = state.agentUnreadRunsByThread[threadKey] ?? []
      if (list.includes(runId)) return {}
      return { agentUnreadRunsByThread: { ...state.agentUnreadRunsByThread, [threadKey]: [...list, runId] } }
    })
  },

  clearAgentUnreadThread: (threadKey) => {
    set((state) => {
      if (!(threadKey in state.agentUnreadRunsByThread)) return {}
      const next = { ...state.agentUnreadRunsByThread }
      delete next[threadKey]
      return { agentUnreadRunsByThread: next }
    })
  },

  requestAgentOpenThread: (target) => set({ pendingAgentOpenThread: target }),

  consumeAgentOpenThread: () => {
    const target = get().pendingAgentOpenThread
    if (target) set({ pendingAgentOpenThread: null })
    return target
  },
})
