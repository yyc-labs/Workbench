import { useEffect, useRef, useState } from 'react'
import type { AgentSessionMeta } from '../../shared/agentRuntime/types'
import { isAgentTurnBusy } from '../lib/agentRuntimeState'
import { isAgentQueueItemPendingDelivery } from '../lib/agentSendQueueState'
import { useAppStore } from '../stores/appStore'
import type { AgentPendingMessage } from '../stores/appStore.types'

/** 派发后等会话进入运行态的上限：超过仍没见到就去队列里报错，避免卡死后续消息。 */
const DISPATCH_CONFIRM_TIMEOUT_MS = 60_000

type Dispatched = { message: AgentPendingMessage; sentAt: number }

function nativeMetaFor(sessions: AgentSessionMeta[], projectId: string, threadId: string): AgentSessionMeta | null {
  return sessions.find((meta) => meta.capabilities.protocol === 'native' && meta.ref.projectId === projectId && meta.ref.sessionId === threadId) ?? null
}

/**
 * 输入框待发送队列的派发器（全局挂载一次）：
 * 同一会话空闲后取队首作为一个新的 run 发出；该会话前一条 run 未结束（含 queued/running/审批中）不推进，
 * 保证「等本轮结束再发」的 FIFO 语义（其他会话并行不影响）；失败时把消息放回队首并带上错误，暂停自动重试。
 *
 * 判忙与落地确认都用统一会话目录里的 `turn`：主进程在每个 native 事件后广播会话元信息，
 * 因此不再需要单独维护 run 列表。
 */
export function useLocalAgentQueuedDispatch(): void {
  const queues = useAppStore((s) => s.agentPendingMessages)
  const runtimeSessions = useAppStore((s) => s.agentRuntimeSessions)
  const loadRuntimeSessions = useAppStore((s) => s.loadAgentRuntimeSessions)
  const sendPrompt = useAppStore((s) => s.sendAgentRuntimePrompt)
  const agentEnabled = useAppStore((s) => s.localAgentConfig.enabled)
  const takeMessage = useAppStore((s) => s.takeAgentPendingMessage)
  const prependMessage = useAppStore((s) => s.prependAgentPendingMessage)
  /** key → 已派发但还没进入运行态的消息：落地（或确认失败）前不推进下一条。 */
  const dispatchedRef = useRef(new Map<string, Dispatched>())
  /** 正在补拉统一会话目录的项目：派发前要先拿到会话引用。 */
  const loadingSessionsRef = useRef(new Set<string>())
  /** 派发结果回来后强制再跑一轮：极快结束的 run 可能赶在状态广播前就结束了。 */
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const failDispatch = (key: string, dispatched: Dispatched, error: string) => {
      dispatchedRef.current.delete(key)
      prependMessage({ ...dispatched.message, error })
      setTick((value) => value + 1)
    }

    for (const [key, items] of Object.entries(queues)) {
      const head = items[0]
      // error 或仍压着一次未落地的插话（sending / steerMessageId）：这时派发它等于把同一条消息再发一次。
      if (!head || head.error || head.demo || isAgentQueueItemPendingDelivery(head)) continue
      // 总开关关闭时排队项原地保留：不去撞「已停用」错误，重新开启后自然继续。
      if (!agentEnabled) continue
      // 统一发送需要完整会话引用：目录里还没这个会话时先补拉统一列表（同时带回过期状态）。
      const meta = nativeMetaFor(runtimeSessions, head.projectId, head.threadId)
      if (!meta) {
        if (!loadingSessionsRef.current.has(head.projectId)) {
          loadingSessionsRef.current.add(head.projectId)
          // 只补拉这个项目的会话并并入目录，不能替换掉 rail 里其它项目的会话。
          void loadRuntimeSessions({ projectId: head.projectId, limit: 200, merge: true })
            .catch(() => undefined)
            .finally(() => loadingSessionsRef.current.delete(head.projectId))
        }
        continue
      }
      const dispatched = dispatchedRef.current.get(key)
      if (dispatched) {
        const turn = meta.turn
        if (turn.status === 'failed' && (turn.finishedAt ?? 0) >= dispatched.sentAt) {
          failDispatch(key, dispatched, turn.errorCode ?? 'send-failed')
          continue
        }
        // 只认本次派发之后才推进的会话状态；本轮还在旧状态里就继续等。
        const appeared = meta.updatedAt >= dispatched.sentAt && (turn.status === 'running' || turn.status === 'queued' || turn.status === 'waiting-approval' || turn.status === 'completed')
        if (!appeared) {
          if (Date.now() - dispatched.sentAt > DISPATCH_CONFIRM_TIMEOUT_MS) failDispatch(key, dispatched, 'send-failed')
          continue
        }
        dispatchedRef.current.delete(key)
      }
      if (isAgentTurnBusy(meta.turn)) continue
      const message = takeMessage(key)
      if (!message) continue
      const sentAt = Date.now()
      dispatchedRef.current.set(key, { message, sentAt })
      void sendPrompt(meta.ref, {
        text: message.prompt,
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        ...(message.files?.length ? { files: message.files } : {}),
        ...(message.contextNotes?.length ? { contextNotes: message.contextNotes } : {}),
        ...(message.modelId ? { modelId: message.modelId } : {}),
      })
        .then((result) => {
          // 极少数情况下会话仍被判为运行中，统一层把消息插进了上一轮：不需要再等新 run。
          if (result.mode === 'steer') dispatchedRef.current.delete(key)
          setTick((value) => value + 1)
        })
        .catch((error: unknown) => failDispatch(key, { message, sentAt }, error instanceof Error ? error.message : String(error)))
    }
  }, [queues, runtimeSessions, agentEnabled, sendPrompt, loadRuntimeSessions, takeMessage, prependMessage, tick])
}
