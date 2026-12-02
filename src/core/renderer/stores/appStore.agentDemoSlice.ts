import type { StateCreator } from 'zustand'
import type { LocalAgentRunDetail } from '../../shared/localAgent/types'
import { AGENT_DEMO_QUEUE_KEY, isDemoApproval, runToolCallDemo } from '../lib/agentDemo'
import type { AppState } from './appStore.types'

export type AgentDemoSlice = Pick<AppState, 'agentDemoDetail' | 'startAgentDemo' | 'exitAgentDemo'>

export const createAgentDemoSlice: StateCreator<AppState, [], [], AgentDemoSlice> = (set, get) => {
  // 会话级 token：演示跑在 store 里，页面卸载/切路由不会中断。
  let demoToken = 0

  return {
    agentDemoDetail: null,

    startAgentDemo: (input) => {
      const state = get()
      for (const request of state.approvalRequests.filter(isDemoApproval)) {
        void state.respondApproval(request.id, false)
      }
      const existing = state.agentDemoDetail
      demoToken += 1
      const token = demoToken
      void runToolCallDemo({
        projectId: input.projectId,
        projectPath: input.projectPath,
        labels: input.labels,
        existing,
        turnIndex: existing ? existing.messages.filter((message) => message.role === 'user').length : 0,
        onUpdate: (detail: LocalAgentRunDetail) => {
          if (demoToken === token) set({ agentDemoDetail: detail })
        },
        isCancelled: () => demoToken !== token,
        requestApproval: async (approval) => (await window.electronAPI.requestDemoApproval(approval)).approved,
      })
    },

    exitAgentDemo: () => {
      demoToken += 1
      const state = get()
      for (const request of state.approvalRequests.filter(isDemoApproval)) {
        void state.respondApproval(request.id, false)
      }
      const pending = { ...state.localAgentPendingMessages }
      delete pending[AGENT_DEMO_QUEUE_KEY]
      set({ agentDemoDetail: null, localAgentPendingMessages: pending })
    },
  }
}
