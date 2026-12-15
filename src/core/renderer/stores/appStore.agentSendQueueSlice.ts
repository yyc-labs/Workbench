import type { StateCreator } from 'zustand'
import { agentPendingKey } from '../lib/agentThreadKeys'
import type { AppState } from './appStore.types'

export type AgentSendQueueSlice = Pick<AppState, 'agentDemoQueue' | 'enqueueAgentDemoMessage' | 'moveAgentDemoMessage' | 'removeAgentDemoMessage'>

/**
 * 演示会话的排队队列（纯内存，只服务演示脚本）。
 *
 * 真实消息的排队真相已经在主进程统一调度器 / native run 队列里，跨窗口与手机端共用一份，
 * 这里不再承担任何发送职责：演示会话不会启动真实 run，队列只用于把「排队」这一步演出来。
 */
export const createAgentSendQueueSlice: StateCreator<AppState, [], [], AgentSendQueueSlice> = (set, get) => ({
  agentDemoQueue: {},

  enqueueAgentDemoMessage: (message) => {
    const key = agentPendingKey(message.projectId, message.threadId)
    const pending = get().agentDemoQueue
    set({ agentDemoQueue: { ...pending, [key]: [...(pending[key] ?? []), message] } })
  },

  moveAgentDemoMessage: (key, fromId, toId) => {
    const pending = get().agentDemoQueue
    const list = pending[key]
    if (!list) return
    const from = list.findIndex((item) => item.id === fromId)
    const to = list.findIndex((item) => item.id === toId)
    if (from < 0 || to < 0 || from === to) return
    const nextList = [...list]
    const [moved] = nextList.splice(from, 1)
    nextList.splice(to, 0, moved)
    set({ agentDemoQueue: { ...pending, [key]: nextList } })
  },

  removeAgentDemoMessage: (key, id) => {
    const pending = get().agentDemoQueue
    const list = pending[key]
    if (!list) return
    const nextList = list.filter((item) => item.id !== id)
    const next = { ...pending }
    if (nextList.length > 0) next[key] = nextList
    else delete next[key]
    set({ agentDemoQueue: next })
  },
})
