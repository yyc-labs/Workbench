import { useCallback } from 'react'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { toast } from '../../components/ui/toast'
import { clearAgentComposerAttachmentsDraft, clearAgentComposerDraft } from '../../hooks/useAgentDraft'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import type { LocalAgentQueuedMessage } from '../../stores/appStore.types'
import { useAgentPendingEcho } from './useAgentPendingEcho'

type UseAgentMessageSendInput = {
  projectId: string
  threadId: string | null
  turns: LocalAgentRunDetail[]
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
  queuedMessages: LocalAgentQueuedMessage[]
  composerDraftKey: string
  /** start 成功后由页面决定选中哪个会话（项目页/独立页的选择状态不同）。 */
  onStarted: (result: { projectId: string; threadId: string }) => void
}

/**
 * 两个 Agent 入口共用的发送编排：运行中注入/排队、空闲 start、乐观回显与草稿清理。
 * 页面只保留各自的会话选择状态与渲染外壳。
 */
export function useAgentMessageSend({ projectId, threadId, turns, modelId, prompt, setPrompt, attachments, setAttachments, files = [], setFiles, contextNotes = [], setContextNotes, active, latestTurn, queuedMessages, composerDraftKey, onStarted }: UseAgentMessageSendInput) {
  const { t } = useI18n()
  const startRun = useAppStore((s) => s.startLocalAgentRun)
  const steerRun = useAppStore((s) => s.steerLocalAgentRun)
  const enqueueMessage = useAppStore((s) => s.enqueueLocalAgentMessage)
  const busyProjectId = useAppStore((s) => s.localAgentBusyProjectId)
  const sendWhileRunning = useAppStore((s) => s.localAgentConfig.sendWhileRunning)
  const starting = Boolean(projectId && busyProjectId === projectId)
  const { echoMessage, beginEcho, bindThread, clearEcho } = useAgentPendingEcho({ projectId, threadId, turns, starting })

  const handleSend = useCallback(async () => {
    if (!projectId || !modelId) return
    const text = prompt.trim()
    if (!text && attachments.length === 0 && files.length === 0 && contextNotes.length === 0) return
    const sentAttachments = attachments
    const sentFiles = files
    const sentContextNotes = contextNotes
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
    // 运行中或已有待发送消息：统一走输入框队列（默认等本轮结束，可单条立即发送）。
    if (active || queuedMessages.length > 0) {
      if (!threadId) return
      if (active && latestTurn && sendWhileRunning === 'interject') {
        const steered = await steerRun(projectId, latestTurn.summary.id, { text, attachments: sentAttachments, files: sentFiles, ...(sentContextNotes.length ? { contextNotes: sentContextNotes } : {}) })
        if (steered.accepted) {
          clearDraft()
          toast.info(t('localAgent.sendQueue.injected'))
          return
        }
        // 超时只是没等到回执：插话可能已经被 worker 收下，并在下一步落到对话里。
        // 这时不能再落回队列（会被自动派发成新 run，同一条消息发两次），把草稿还给用户自己定。
        if (steered.reason === 'timeout') {
          restoreDraft()
          toast.warning(t('localAgent.sendQueue.injectUnconfirmed'))
          return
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
    // 先清空输入并回显用户消息，再等 start IPC：失败时把草稿与附件原样还回去。
    const echoId = beginEcho({ id: `echo-${Date.now().toString(36)}`, role: 'user', content: text, at: Date.now(), ...(sentAttachments.length ? { attachments: sentAttachments } : {}), ...(sentFiles.length ? { files: sentFiles } : {}), ...(sentContextNotes.length ? { contextNotes: sentContextNotes } : {}) })
    clearDraft()
    const result = await startRun({
      projectId,
      threadId: threadId ?? undefined,
      modelId,
      prompt: text,
      ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
      ...(sentFiles.length ? { files: sentFiles } : {}),
      ...(sentContextNotes.length ? { contextNotes: sentContextNotes } : {}),
    })
    if (!result.ok) {
      clearEcho()
      restoreDraft()
      // 启动失败只留一条 toast：草稿已还原，输入区不再顶一条内联红条。
      // 失败原因可能是一整句英文指引（缺密钥 / 模型配置），给足阅读时间。
      toast.error(t('localAgent.runStartedError', { error: result.error }), { durationMs: 6000 })
      return
    }
    // 新会话的回显需要从“无会话”挂到真实 threadId 上，随后由 worker 落盘消息接管。
    bindThread(echoId, result.threadId)
    onStarted({ projectId, threadId: result.threadId })
  }, [projectId, threadId, modelId, prompt, attachments, files, contextNotes, active, queuedMessages.length, latestTurn, sendWhileRunning, composerDraftKey, setPrompt, setAttachments, setFiles, setContextNotes, startRun, steerRun, enqueueMessage, beginEcho, bindThread, clearEcho, onStarted, t])

  return { starting, echoMessage, handleSend, clearEcho }
}
