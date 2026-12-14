import { useCallback, useState } from 'react'
import type { AgentSessionRef } from '../../../shared/agentRuntime/types'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { toast } from '../../components/ui/toast'
import { clearAgentComposerAttachmentsDraft, clearAgentComposerDraft } from '../../hooks/useAgentDraft'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import type { AgentPendingMessage } from '../../stores/appStore.types'
import { useAgentPendingEcho } from './useAgentPendingEcho'

type UseAgentMessageSendInput = {
  projectId: string
  threadId: string | null
  /** 当前会话的统一引用；新会话在创建前为 null。 */
  ref: AgentSessionRef | null
  turns: LocalAgentRunDetail[]
  /** 本次发送要用的 Agent：'native' 或 ACP agentId。 */
  targetAgentId: string
  modelId: string
  prompt: string
  setPrompt: (value: string) => void
  attachments: LocalAgentImageAttachment[]
  setAttachments: (value: LocalAgentImageAttachment[]) => void
  /** 粘贴/拖入的文件引用：随消息发给模型，不做落盘复制。 */
  files?: LocalAgentFileAttachment[]
  setFiles?: (value: LocalAgentFileAttachment[]) => void
  /** 浏览器标签 / 网页标注等上下文备注：只进模型提示。 */
  contextNotes?: LocalAgentContextNote[]
  setContextNotes?: (value: LocalAgentContextNote[]) => void
  /** 当前会话是否在运行（决定等待/注入/排队）。 */
  active: boolean
  latestTurn: LocalAgentRunDetail | null
  queuedMessages: AgentPendingMessage[]
  composerDraftKey: string
  /** start 成功后由页面决定选中哪个会话（项目页/独立页的选择状态不同）。 */
  onStarted: (result: { projectId: string; threadId: string }) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 两个 Agent 入口共用的发送编排：运行中注入/排队、空闲发送、乐观回显与草稿清理。
 * 写路径统一走 Agent Runtime IPC（`agent.session.*` 的桌面等价），不再直连 LocalAgent IPC。
 * 目标 Agent 由输入框选择：当前会话同源就直接续发，否则新建对应 Agent 的会话再发送。
 */
export function useAgentMessageSend({ projectId, threadId, ref, turns, targetAgentId, modelId, prompt, setPrompt, attachments, setAttachments, files = [], setFiles, contextNotes = [], setContextNotes, active, latestTurn, queuedMessages, composerDraftKey, onStarted }: UseAgentMessageSendInput) {
  const { t } = useI18n()
  const createSession = useAppStore((s) => s.createAgentRuntimeSession)
  const sendPrompt = useAppStore((s) => s.sendAgentRuntimePrompt)
  const archiveSession = useAppStore((s) => s.archiveAgentRuntimeSession)
  const enqueueMessage = useAppStore((s) => s.enqueueAgentPendingMessage)
  const sendWhileRunning = useAppStore((s) => s.localAgentConfig.sendWhileRunning)
  const [starting, setStarting] = useState(false)
  const { echoMessage, beginEcho, bindThread, clearEcho } = useAgentPendingEcho({ projectId, threadId, turns, starting })

  const handleSend = useCallback(async () => {
    const nativeTarget = targetAgentId === 'native'
    if (!projectId || starting) return
    if (nativeTarget && !modelId) return
    const text = prompt.trim()
    if (!text && attachments.length === 0 && files.length === 0 && contextNotes.length === 0) return
    const sentAttachments = attachments
    const sentFiles = files
    const sentContextNotes = contextNotes
    const promptInput = {
      text,
      ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
      ...(sentFiles.length ? { files: sentFiles } : {}),
      ...(sentContextNotes.length ? { contextNotes: sentContextNotes } : {}),
      ...(nativeTarget ? { modelId } : {}),
    }
    // 当前会话与目标 Agent 同源才续发；切换 Agent 视为新会话。
    const reuseSession = ref !== null && ref.agentId === targetAgentId
    const clearDraft = () => {
      clearAgentComposerDraft(composerDraftKey)
      clearAgentComposerAttachmentsDraft(composerDraftKey)
      setPrompt('')
      setAttachments([])
      setFiles?.([])
      setContextNotes?.([])
    }
    const restoreDraft = () => {
      setPrompt(text)
      setAttachments(sentAttachments)
      setFiles?.(sentFiles)
      setContextNotes?.(sentContextNotes)
    }
    // 本机会话运行中或已有待发送消息：统一走输入框队列（默认等本轮结束，可单条立即发送）。
    if (nativeTarget && reuseSession && (active || queuedMessages.length > 0)) {
      if (!threadId) return
      // 只有真正在跑本轮时才插话；审批等待/收尾阶段交给队列，避免被统一队列静默收下。
      if (active && ref && latestTurn?.summary.status === 'running' && sendWhileRunning === 'interject') {
        try {
          const result = await sendPrompt(ref, promptInput)
          clearDraft()
          toast.info(t(result.mode === 'steer' ? 'localAgent.sendQueue.injected' : 'localAgent.sendQueue.queuedAfterTurn'))
          return
        } catch (error) {
          // 超时只是没等到回执：插话可能已经被 worker 收下，并在下一步落到对话里。
          // 这时不能再落回队列（会被自动派发成新 run，同一条消息发两次），把草稿还给用户自己定。
          if (errorMessage(error) === 'timeout') {
            restoreDraft()
            toast.warning(t('localAgent.sendQueue.injectUnconfirmed'))
            return
          }
          // 其它失败按「未注入」处理：退回本窗口待发送队列，由派发器接续。
        }
      }
      enqueueMessage({
        id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId,
        threadId,
        modelId,
        prompt: text,
        ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
        ...(sentFiles.length ? { files: sentFiles } : {}),
        ...(sentContextNotes.length ? { contextNotes: sentContextNotes } : {}),
        createdAt: Date.now(),
      })
      clearDraft()
      return
    }
    // 先清空输入并回显用户消息，再等统一发送受理：失败时把草稿与附件原样还回去。
    const echoId = beginEcho({ id: `echo-${Date.now().toString(36)}`, role: 'user', content: text, at: Date.now(), ...(sentAttachments.length ? { attachments: sentAttachments } : {}), ...(sentFiles.length ? { files: sentFiles } : {}), ...(sentContextNotes.length ? { contextNotes: sentContextNotes } : {}) })
    clearDraft()
    setStarting(true)
    let target = reuseSession ? ref : null
    let created: AgentSessionRef | null = null
    try {
      if (!target) {
        // 新会话：先建目标 Agent 的会话拿到 ref，再把首轮送进去（threadId 由会话创建返回）。
        const snapshot = await createSession({ agentId: targetAgentId, projectId, ...(nativeTarget ? { modelId } : {}) })
        target = snapshot.session.ref
        created = target
        bindThread(echoId, target.sessionId)
      }
      // ACP 的插话/排队由统一调度器决定：空闲直接发送，运行中按能力插话或排队。
      const result = await sendPrompt(target, promptInput)
      if (created || target.sessionId !== threadId) onStarted({ projectId, threadId: target.sessionId })
      // 页面以为空闲、主进程仍判为运行中时，统一层会插话/排队：给用户一个交代。
      if (result.mode === 'steer') toast.info(t('localAgent.sendQueue.injected'))
      else if (result.mode === 'queued') toast.info(t('localAgent.sendQueue.queuedAfterTurn'))
    } catch (error) {
      clearEcho()
      restoreDraft()
      // 建会话成功但首轮没送出去：归档这条空会话，别在侧栏留一个幽灵。
      if (created) void archiveSession(created, true).catch(() => undefined)
      // 启动失败只留一条 toast：草稿已还原，输入区不再顶一条内联红条。
      // 失败原因可能是一整句英文指引（缺密钥 / 模型配置），给足阅读时间。
      toast.error(t('localAgent.runStartedError', { error: errorMessage(error) }), { durationMs: 6000 })
    } finally {
      setStarting(false)
    }
  }, [
    projectId,
    threadId,
    ref,
    targetAgentId,
    modelId,
    prompt,
    attachments,
    files,
    contextNotes,
    active,
    queuedMessages.length,
    latestTurn,
    sendWhileRunning,
    composerDraftKey,
    setPrompt,
    setAttachments,
    setFiles,
    setContextNotes,
    createSession,
    sendPrompt,
    archiveSession,
    enqueueMessage,
    beginEcho,
    bindThread,
    clearEcho,
    onStarted,
    starting,
    t,
  ])

  return { starting, echoMessage, handleSend, clearEcho }
}
