import { useEffect, useRef, useState } from 'react'
import { isTerminalLocalAgentStatus } from '../../shared/localAgent/runLifecycle'
import { useAppStore } from '../stores/appStore'
import { isAgentQueueItemPendingDelivery } from '../lib/agentSendQueueState'

/**
 * 输入框待发送队列的派发器（全局挂载一次）：
 * 同一会话空闲后取队首作为一个新的 run 发出；该会话前一条 run 未结束（含 queued/running/审批中）不推进，
 * 保证「等本轮结束再发」的 FIFO 语义（其他会话并行不影响）；失败时把消息放回队首并带上错误，暂停自动重试。
 */
export function useLocalAgentQueuedDispatch(): void {
  const queues = useAppStore((s) => s.localAgentPendingMessages)
  const runs = useAppStore((s) => s.localAgentRuns)
  const runsByProjectId = useAppStore((s) => s.localAgentRunsByProjectId)
  const startRun = useAppStore((s) => s.startLocalAgentRun)
  const agentEnabled = useAppStore((s) => s.localAgentConfig.enabled)
  const loadRuns = useAppStore((s) => s.loadLocalAgentRuns)
  const takeMessage = useAppStore((s) => s.takeLocalAgentQueuedMessage)
  const prependMessage = useAppStore((s) => s.prependLocalAgentMessage)
  /** key → 已派发的 runId（或 pending 占位）：该 run 结束前不推进下一条。 */
  const dispatchedRef = useRef(new Map<string, string>())
  /** 正在补拉运行快照的项目：避免同一项目重复触发。 */
  const loadingProjectsRef = useRef(new Set<string>())
  /** 派发结果回来后强制再跑一轮：极快结束的 run 可能赶在 runId 落位前就发了终态事件。 */
  const [tick, setTick] = useState(0)

  useEffect(() => {
    for (const [key, items] of Object.entries(queues)) {
      const head = items[0]
      // error 或仍压着一次未落地的插话（sending / steerMessageId）：这时派发它等于把同一条消息再发一次。
      if (!head || head.error || head.demo || isAgentQueueItemPendingDelivery(head)) continue
      // 总开关关闭时排队项原地保留：不去撞「已停用」错误，重新开启后自然继续。
      if (!agentEnabled) continue
      const dispatched = dispatchedRef.current.get(key)
      if (dispatched) {
        const run = runs.find((item) => item.id === dispatched)
        // 已发出的 run 还没同步到列表：继续等；结束（含 undone）才轮到下一条。
        if (!run || !isTerminalLocalAgentStatus(run.status)) continue
        dispatchedRef.current.delete(key)
      }
      // 队列会从本地存储恢复：该项目的运行快照还没拉过时先补拉，避免把仍在跑的运行误判为空闲。
      if (!runsByProjectId[head.projectId]) {
        if (!loadingProjectsRef.current.has(head.projectId)) {
          loadingProjectsRef.current.add(head.projectId)
          void loadRuns(head.projectId)
            .catch(() => undefined)
            .finally(() => loadingProjectsRef.current.delete(head.projectId))
        }
        continue
      }
      const threadBusy = runs.some((item) => item.projectId === head.projectId && (item.threadId ?? item.id) === head.threadId && !isTerminalLocalAgentStatus(item.status))
      if (threadBusy) continue
      const message = takeMessage(key)
      if (!message) continue
      dispatchedRef.current.set(key, `pending:${message.id}`)
      void startRun(
        {
          projectId: message.projectId,
          threadId: message.threadId,
          modelId: message.modelId,
          prompt: message.prompt,
          ...(message.attachments?.length ? { attachments: message.attachments } : {}),
          ...(message.files?.length ? { files: message.files } : {}),
          ...(message.contextNotes?.length ? { contextNotes: message.contextNotes } : {}),
        },
        { loadThread: false },
      )
        .then((result) => {
          if (result.ok) {
            dispatchedRef.current.set(key, result.runId)
            setTick((value) => value + 1)
            return
          }
          dispatchedRef.current.delete(key)
          prependMessage({ ...message, error: result.error || 'send-failed' })
        })
        .catch((error: unknown) => {
          dispatchedRef.current.delete(key)
          prependMessage({ ...message, error: error instanceof Error ? error.message : String(error) })
        })
    }
  }, [queues, runs, runsByProjectId, agentEnabled, startRun, loadRuns, takeMessage, prependMessage, tick])
}
