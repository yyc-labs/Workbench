import { useCallback, useEffect, useState } from 'react'
import { isTerminalLocalAgentStatus } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentMessage, LocalAgentRunDetail } from '../../../shared/localAgent/types'

/** 发送即回显：start IPC 与线程回读完成前，先用乐观用户消息撑住对话流。 */
export type PendingEcho = {
  projectId: string
  /** 发送时所在会话；新会话为 null，start 返回后通过 bindThread 挂到真实 threadId。 */
  threadId: string | null
  message: LocalAgentMessage
}

/** 乐观回显与 worker 落盘的真实用户消息判定同一：内容相同或附件（图片/文件/上下文备注）id 相同，且时间不早于回显。 */
export function isEchoMessage(real: LocalAgentMessage, echo: LocalAgentMessage): boolean {
  if (real.role !== 'user' || real.id === echo.id) return false
  if (real.at < echo.at - 1_500) return false
  if (echo.content) return real.content === echo.content
  const ids = (message: LocalAgentMessage) => [...(message.attachments ?? []).map((item) => `img:${item.id}`), ...(message.files ?? []).map((item) => `file:${item.id}`), ...(message.contextNotes ?? []).map((item) => `note:${item.id}`)].join('|')
  const echoIds = ids(echo)
  return echoIds.length > 0 && ids(real) === echoIds
}

type UseAgentPendingEchoInput = {
  projectId: string
  threadId: string | null
  turns: LocalAgentRunDetail[]
  starting: boolean
}

/**
 * 两个 Agent 入口（项目内会话页 / Agents 工作区）共用的发送回显状态机：
 * 真实消息接管前展示、切换项目/会话自动隐去、直接终态时让位给失败块。
 */
export function useAgentPendingEcho({ projectId, threadId, turns, starting }: UseAgentPendingEchoInput) {
  const [pending, setPending] = useState<PendingEcho | null>(null)

  // 新会话回显会先 bindThread 挂到真实 threadId，而页面切到该会话（activeThread）稍晚一步：
  // 这段窗口里 threadId 仍是 null，不能据此把回显藏掉，否则会瞬间闪回「新建态」空页。
  // 离开当前会话会经 resetComposerState 清掉回显，所以「当前 threadId 为 null」时放心展示。
  const visible = pending && pending.projectId === projectId && (!threadId || !pending.threadId || pending.threadId === threadId) ? pending : null
  const visibleMessage = visible?.message ?? null
  const answered = Boolean(visibleMessage && turns.some((turn) => turn.messages.some((message) => isEchoMessage(message, visibleMessage))))
  const echoMessage = answered ? null : visibleMessage
  const latestTurn = turns[turns.length - 1] ?? null

  // 真实用户消息已进线程：撤掉乐观回显，避免与新消息短暂双份。
  useEffect(() => {
    if (answered) setPending(null)
  }, [answered])

  // 新 run 还没写出用户消息就直接终态（worker 未启动等）：回显交给失败块，避免等待动画常驻。
  useEffect(() => {
    if (!latestTurn || !echoMessage || starting) return
    if (latestTurn.summary.startedAt >= echoMessage.at && isTerminalLocalAgentStatus(latestTurn.summary.status)) setPending(null)
  }, [latestTurn, echoMessage, starting])

  const beginEcho = useCallback(
    (message: LocalAgentMessage): string => {
      setPending({ projectId, threadId, message })
      return message.id
    },
    [projectId, threadId],
  )

  /** 新会话：start 返回后把回显从「无会话」挂到真实 threadId 上。 */
  const bindThread = useCallback((echoId: string, targetThreadId: string) => {
    setPending((current) => (current && current.message.id === echoId ? { ...current, threadId: targetThreadId } : current))
  }, [])

  const clearEcho = useCallback(() => setPending(null), [])

  return { echoMessage, beginEcho, bindThread, clearEcho }
}
