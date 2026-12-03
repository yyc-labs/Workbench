import { useCallback } from 'react'
import type { LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentRunDetail } from '../../../shared/localAgent/types'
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
  /** 当前会话是否在运行（决定等待/注入/排队）。 */
  active: boolean
  latestTurn: LocalAgentRunDetail | null
  queuedMessages: LocalAgentQueuedMessage[]
  composerDraftKey: string
  setStartError: (message: string | null) => void
  setNotice: (message: string | null) => void
  /** start 成功后由页面决定选中哪个会话（项目页/独立页的选择状态不同）。 */
  onStarted: (result: { projectId: string; threadId: string }) => void
}

/**
 * 两个 Agent 入口共用的发送编排：运行中注入/排队、空闲 start、乐观回显与草稿清理。
 * 页面只保留各自的会话选择状态与渲染外壳。
 */
export function useAgentMessageSend({ projectId, threadId, turns, modelId, prompt, setPrompt, attachments, setAttachments, files = [], setFiles, active, latestTurn, queuedMessages, composerDraftKey, setStartError, setNotice, onStarted }: UseAgentMessageSendInput) {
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
    if (!text && attachments.length === 0 && files.length === 0) return
    const sentAttachments = attachments
    const sentFiles = files
    const clearDraft = () => {
      clearAgentComposerDraft(composerDraftKey)
      clearAgentComposerAttachmentsDraft(composerDraftKey)
      setPrompt('')
      setAttachments([])
      setFiles?.([])
    }
    const restoreDraft = () => {
      setPrompt(text)
      setAttachments(sentAttachments)
      setFiles?.(sentFiles)
    }
    setStartError(null)
    setNotice(null)
    // 运行中或已有待发送消息：统一走输入框队列（默认等本轮结束，可单条立即发送）。
    if (active || queuedMessages.length > 0) {
      if (!threadId) return
      if (active && latestTurn && sendWhileRunning === 'interject' && sentAttachments.length === 0 && sentFiles.length === 0) {
        const steered = await steerRun(projectId, latestTurn.summary.id, text)
        if (steered.accepted) {
          clearDraft()
          setNotice(t('localAgent.sendQueue.injected'))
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
        createdAt: Date.now(),
      })
      clearDraft()
      setNotice(t(active && sendWhileRunning === 'interject' && (sentAttachments.length > 0 || sentFiles.length > 0) ? 'localAgent.sendQueue.attachmentsQueued' : 'localAgent.sendQueue.queued'))
      return
    }
    // 先清空输入并回显用户消息，再等 start IPC：失败时把草稿与附件原样还回去。
    const echoId = beginEcho({ id: `echo-${Date.now().toString(36)}`, role: 'user', content: text, at: Date.now(), ...(sentAttachments.length ? { attachments: sentAttachments } : {}), ...(sentFiles.length ? { files: sentFiles } : {}) })
    clearDraft()
    const result = await startRun({
      projectId,
      threadId: threadId ?? undefined,
      modelId,
      prompt: text,
      ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
      ...(sentFiles.length ? { files: sentFiles } : {}),
    })
    if (!result.ok) {
      clearEcho()
      restoreDraft()
      setStartError(t('localAgent.runStartedError', { error: result.error }))
      return
    }
    // 新会话的回显需要从“无会话”挂到真实 threadId 上，随后由 worker 落盘消息接管。
    bindThread(echoId, result.threadId)
    onStarted({ projectId, threadId: result.threadId })
  }, [projectId, threadId, modelId, prompt, attachments, files, active, queuedMessages.length, latestTurn, sendWhileRunning, composerDraftKey, setPrompt, setAttachments, setFiles, setStartError, setNotice, startRun, steerRun, enqueueMessage, beginEcho, bindThread, clearEcho, onStarted, t])

  return { starting, echoMessage, handleSend, clearEcho }
}
