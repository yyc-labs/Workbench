import { useCallback } from 'react'
import type { LocalAgentFileAttachment, LocalAgentImageAttachment } from '../../../shared/localAgent/types'
import { useAgentComposerAttachmentsDraft } from '../../hooks/useAgentDraft'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { MAX_AGENT_FILES, prepareAttachedPaths, resolveProjectDragPaths } from './agentFiles'
import { compressImageForAgent } from './agentImage'

type UseAgentComposerAttachmentsOptions = {
  /** 草稿桶：项目 + 会话。 */
  draftKey: string
  /** 当前对话所属项目路径；拖拽/粘贴的项目相对路径以它为根。 */
  projectPath: string | null | undefined
  /** 附件超限/不支持等可预期提示写进输入区。 */
  setStartError: (message: string | null) => void
}

/**
 * Agent 输入框附件管道（图片压缩、文件/目录引用、项目树拖入）。
 * 项目页与全局 Agents 页共用这一份，页面只传草稿 key 与项目路径。
 */
export function useAgentComposerAttachments({ draftKey, projectPath, setStartError }: UseAgentComposerAttachmentsOptions) {
  const { t } = useI18n()
  const maxImages = useAppStore((s) => s.localAgentConfig.maxImagesPerMessage)
  const [attachments, setAttachments, fileAttachments, setFileAttachments] = useAgentComposerAttachmentsDraft(draftKey)

  const handleAttachFiles = useCallback(
    async (files: File[]) => {
      const room = maxImages - attachments.length
      if (room <= 0) {
        setStartError(t('localAgent.imageLimit', { count: String(maxImages) }))
        return
      }
      const compressed = await Promise.all(files.slice(0, room).map((file) => compressImageForAgent(file)))
      const accepted = compressed.filter((item): item is LocalAgentImageAttachment => Boolean(item))
      if (accepted.length === 0) {
        setStartError(t('localAgent.imageUnsupported'))
        return
      }
      setStartError(null)
      setAttachments((previous) => [...previous, ...accepted].slice(0, maxImages))
    },
    [attachments.length, maxImages, setStartError, t],
  )

  const handleAttachFilePaths = useCallback(
    async (paths: string[]) => {
      console.log('[agent-drop] attach paths', { count: paths.length, hasProjectPath: Boolean(projectPath) })
      if (!projectPath) {
        setStartError(t('localAgent.noProject'))
        return
      }
      const existing = new Set(fileAttachments.map((item) => item.path))
      const { files: prepared, imageFiles } = await prepareAttachedPaths(paths, projectPath, existing)
      console.log('[agent-drop] prepare result', { files: prepared.map((item) => `${item.kind ?? 'file'}:${item.relativePath ?? item.path}`), imageFiles: imageFiles.length, room: MAX_AGENT_FILES - fileAttachments.length })
      if (imageFiles.length > 0) await handleAttachFiles(imageFiles)
      if (prepared.length === 0) return
      const room = MAX_AGENT_FILES - fileAttachments.length
      if (room <= 0) {
        setStartError(t('localAgent.fileLimit', { count: String(MAX_AGENT_FILES) }))
        return
      }
      setStartError(null)
      setFileAttachments((previous) => [...previous, ...prepared.slice(0, room)].slice(0, MAX_AGENT_FILES))
    },
    [fileAttachments, handleAttachFiles, projectPath, setStartError, t],
  )

  const handleAttachProjectPaths = useCallback(
    async (relativePaths: string[]) => {
      console.log('[agent-drop] attach project paths', { relativePaths, hasProjectPath: Boolean(projectPath) })
      if (!projectPath) return
      await handleAttachFilePaths(resolveProjectDragPaths(projectPath, relativePaths))
    },
    [handleAttachFilePaths, projectPath],
  )

  const removeAttachment = useCallback((id: string) => setAttachments((previous) => previous.filter((item) => item.id !== id)), [setAttachments])
  const removeFile = useCallback((id: string) => setFileAttachments((previous) => previous.filter((item) => item.id !== id)), [setFileAttachments])

  /** 直接展开进 <AgentComposer> 的附件相关 props：新增附件能力只改这里。 */
  const composerAttachmentProps: {
    attachments: LocalAgentImageAttachment[]
    fileAttachments: LocalAgentFileAttachment[]
    onAttachFiles: (files: File[]) => void
    onRemoveAttachment: (id: string) => void
    onAttachFilePaths: (paths: string[]) => void
    onAttachProjectPaths: (paths: string[]) => void
    onRemoveFile: (id: string) => void
  } = {
    attachments,
    fileAttachments,
    onAttachFiles: (files) => {
      void handleAttachFiles(files)
    },
    onRemoveAttachment: removeAttachment,
    onAttachFilePaths: (paths) => {
      void handleAttachFilePaths(paths)
    },
    onAttachProjectPaths: (paths) => {
      void handleAttachProjectPaths(paths)
    },
    onRemoveFile: removeFile,
  }

  return { attachments, setAttachments, fileAttachments, setFileAttachments, handleAttachFiles, handleAttachFilePaths, handleAttachProjectPaths, composerAttachmentProps }
}
