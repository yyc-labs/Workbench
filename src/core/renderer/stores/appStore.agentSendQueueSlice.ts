import type { StateCreator } from 'zustand'
import { agentPendingKey } from '../lib/agentThreadKeys'
import { loadPersistedAgentSendQueue, persistAgentSendQueue } from '../lib/agentSendQueueStorage'
import type { AppState } from './appStore.types'

export type AgentSendQueueSlice = Pick<AppState, 'agentPendingMessages' | 'enqueueAgentPendingMessage' | 'prependAgentPendingMessage' | 'moveAgentPendingMessage' | 'removeAgentPendingMessage' | 'takeAgentPendingMessage' | 'updateAgentPendingMessage'>

/**
 * 输入框「待发送」队列（纯渲染层状态）。
 *
 * 它不是主进程 run 队列的一部分：运行中再发消息先停在这里，等会话空闲后由
 * `useLocalAgentQueuedDispatch` 逐条走统一 Agent Runtime 发送。因此既不进主进程，
 * 也不再上报手机。
 */
export const createAgentSendQueueSlice: StateCreator<AppState, [], [], AgentSendQueueSlice> = (set, get) => ({
  agentPendingMessages: loadPersistedAgentSendQueue(),

  enqueueAgentPendingMessage: (message) => {
    const key = agentPendingKey(message.projectId, message.threadId)
    const pending = get().agentPendingMessages
    const next = { ...pending, [key]: [...(pending[key] ?? []), message] }
    set({ agentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  prependAgentPendingMessage: (message) => {
    const key = agentPendingKey(message.projectId, message.threadId)
    const pending = get().agentPendingMessages
    const next = { ...pending, [key]: [message, ...(pending[key] ?? [])] }
    set({ agentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  moveAgentPendingMessage: (key, fromId, toId) => {
    const pending = get().agentPendingMessages
    const list = pending[key]
    if (!list) return
    const from = list.findIndex((item) => item.id === fromId)
    const to = list.findIndex((item) => item.id === toId)
    if (from < 0 || to < 0 || from === to) return
    const nextList = [...list]
    const [moved] = nextList.splice(from, 1)
    nextList.splice(to, 0, moved)
    const next = { ...pending, [key]: nextList }
    set({ agentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  removeAgentPendingMessage: (key, id) => {
    const pending = get().agentPendingMessages
    const list = pending[key]
    if (!list) return
    const nextList = list.filter((item) => item.id !== id)
    const next = { ...pending }
    if (nextList.length > 0) next[key] = nextList
    else delete next[key]
    set({ agentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  takeAgentPendingMessage: (key) => {
    const head = get().agentPendingMessages[key]?.[0]
    if (!head) return null
    get().removeAgentPendingMessage(key, head.id)
    return head
  },

  updateAgentPendingMessage: (key, id, patch) => {
    const pending = get().agentPendingMessages
    const list = pending[key]
    if (!list) return
    const next = { ...pending, [key]: list.map((item) => (item.id === id ? { ...item, ...patch } : item)) }
    set({ agentPendingMessages: next })
    persistAgentSendQueue(next)
  },
})
