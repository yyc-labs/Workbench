import { useCallback, useState } from 'react'
import type { AgentSessionRef } from '../../../shared/agentRuntime/types'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { toast } from '../../components/ui/toast'
import { clearAgentComposerAttachmentsDraft, clearAgentComposerDraft } from '../../hooks/useAgentDraft'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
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
  /** 当前会话是否在运行（决定注入还是排队）。 */
  active: boolean
  composerDraftKey: string
  /** start 成功后由页面决定选中哪个会话（项目页/独立页的选择状态不同）。 */
  onStarted: (result: { projectId: string; threadId: string }) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 与统一层同格式的排队 operationId：自己生成才能按它挂附件快照。 */
function newOperationId(): string {
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 两个 Agent 入口共用的发送编排：运行中注入/排队、空闲发送、乐观回显与草稿清理。
 * 写路径统一走 Agent Runtime IPC（`agent.session.*` 的桌面等价），不再直连 LocalAgent IPC。
 * 目标 Agent 由输入框选择：当前会话同源就直接续发，否则新建对应 Agent 的会话再发送。
 */
export function useAgentMessageSend({ projectId, threadId, ref, turns, targetAgentId, modelId, prompt, setPrompt, attachments, setAttachments, files = [], setFiles, contextNotes = [], setContextNotes, active, composerDraftKey, onStarted }: UseAgentMessageSendInput) {
  const { t } = useI18n()
  const createSession = useAppStore((s) => s.createAgentRuntimeSession)
  const sendPrompt = useAppStore((s) => s.sendAgentRuntimePrompt)
  const archiveSession = useAppStore((s) => s.archiveAgentRuntimeSession)
  const rememberPreview = useAppStore((s) => s.rememberAgentQueuePreview)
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
    /**
     * 会话已在运行：消息一律交给主进程，由它按意图决定插话还是排队。
     * 「排队等待」是用户设置，必须随消息一起送进去——队列只有一份真相，渲染层拦住等于别的窗口插不进来。
     */
    if (reuseSession && ref && active) {
      const operationId = newOperationId()
      try {
        const result = await sendPrompt(ref, { ...promptInput, operationId, intent: sendWhileRunning === 'interject' ? 'auto' : 'queue' })
        // 排上队的那条要把附件留在本窗口：队列广播只有正文与计数，卡片缩略图靠这份快照补齐。
        if (result.mode === 'queued') rememberPreview(operationId, { attachments: sentAttachments, files: sentFiles, contextNotes: sentContextNotes })
        clearDraft()
        if (result.mode === 'steer') toast.info(t('localAgent.sendQueue.injected'))
        else if (result.mode === 'queued') toast.info(t('localAgent.sendQueue.queuedAfterTurn'))
        return
      } catch (error) {
        // 主进程直接拒了（会话已归档、连接断开等）：草稿原样留在输入框，让用户自己决定。
        toast.error(t('localAgent.runStartedError', { error: errorMessage(error) }), { durationMs: 6000 })
        return
      }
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
      // 空闲发送按本轮处理；页面以为空闲、主进程仍判为运行中时，统一层会插话或排队。
      const operationId = newOperationId()
      const result = await sendPrompt(target, { ...promptInput, operationId, intent: 'auto' })
      if (result.mode === 'queued') rememberPreview(operationId, { attachments: sentAttachments, files: sentFiles, contextNotes: sentContextNotes })
      if (created || target.sessionId !== threadId) onStarted({ projectId, threadId: target.sessionId })
      if (result.mode === 'steer') toast.info(t('localAgent.sendQueue.injected'))
      else if (result.mode === 'queued') toast.info(t('localAgent.sendQueue.queuedAfterTurn'))
    } catch (error) {
      clearEcho()
      restoreDraft()
      // 同一项目已有同种 Agent 会话正在跑：主进程拒绝本轮，给明确提示而不是抛原始错误串。
      // 草稿原样保留，等当前会话跑完再发即可。
      if (errorMessage(error) === 'ACP_SESSION_BUSY') {
        toast.error(t('agentRuntime.sessionBusy'), { durationMs: 6000 })
        return
      }
      // 建会话成功但首轮没送出去：归档这条空会话，别在侧栏留一个幽灵。
      if (created) void archiveSession(created, true).catch(() => undefined)
      // 启动失败只留一条 toast：草稿已还原，输入区不再顶一条内联红条。
      // 失败原因可能是一整句英文指引（缺密钥 / 模型配置），给足阅读时间。
      toast.error(t('localAgent.runStartedError', { error: errorMessage(error) }), { durationMs: 6000 })
    } finally {
      setStarting(false)
    }
  }, [projectId, threadId, ref, targetAgentId, modelId, prompt, attachments, files, contextNotes, active, sendWhileRunning, composerDraftKey, setPrompt, setAttachments, setFiles, setContextNotes, createSession, sendPrompt, archiveSession, rememberPreview, beginEcho, bindThread, clearEcho, onStarted, starting, t])

  return { starting, echoMessage, handleSend, clearEcho }
}
