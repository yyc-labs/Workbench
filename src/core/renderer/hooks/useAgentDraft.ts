import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react'
import type { LocalAgentFileAttachment, LocalAgentImageAttachment } from '../../shared/localAgent/types'

/** 未发送的输入按「项目 + 会话」分桶保存在本地存储：应用退出、窗口重开、界面重载都能接着写。 */
const COMPOSER_DRAFT_PREFIX = 'yworkbench:agent-composer-draft:'
/** 草稿附带的图片/文件：元数据与图片数据分开存，避免一张超图把整份草稿写坏。 */
const COMPOSER_ATTACHMENTS_PREFIX = 'yworkbench:agent-composer-attachments:'
const COMPOSER_ATTACHMENT_IMAGE_PREFIX = 'yworkbench:agent-composer-attachment-image:'
/** localStorage 容量有限：单图与总量都设上限，超出的图片只保留在内存里，不影响文字/文件草稿。 */
const MAX_DRAFT_ATTACHMENT_IMAGE_CHARS = 2_000_000
const MAX_DRAFT_ATTACHMENT_TOTAL_CHARS = 4_000_000
/** 提问面板的作答进度按审批 id 保存：同一张问题卡重新挂载后能接着选。 */
const QUESTION_DRAFT_PREFIX = 'yworkbench:agent-question-draft:'

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式或配额已满时放弃持久化，不影响输入本身。
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

export function agentComposerDraftKey(projectId: string, threadId: string | null | undefined): string {
  return `${COMPOSER_DRAFT_PREFIX}${projectId}:${threadId ?? 'new'}`
}

function readComposerDraft(key: string): string {
  return safeGet(key) ?? ''
}

function writeComposerDraft(key: string, value: string): void {
  if (value) safeSet(key, value)
  else safeRemove(key)
}

/** 发送成功即删除草稿：不等输入框的 250ms 防抖，避免窗口立刻关闭时残留。 */
export function clearAgentComposerDraft(key: string): void {
  safeRemove(key)
}

/** 切换会话时载入该会话自己的草稿；输入停顿 250ms 后落盘，发送清空即删除。 */
export function useAgentComposerDraft(key: string): readonly [string, (value: string) => void] {
  const [value, setValue] = useState(() => readComposerDraft(key))
  const loadedKeyRef = useRef(key)

  useEffect(() => {
    if (loadedKeyRef.current === key) return
    loadedKeyRef.current = key
    setValue(readComposerDraft(key))
  }, [key])

  useEffect(() => {
    const timer = setTimeout(() => writeComposerDraft(key, value), 250)
    return () => clearTimeout(timer)
  }, [key, value])

  return [value, setValue] as const
}

type StoredImageMeta = Pick<LocalAgentImageAttachment, 'id' | 'name' | 'mimeType' | 'width' | 'height'>

type StoredAttachmentDraft = {
  images: StoredImageMeta[]
  files: LocalAgentFileAttachment[]
}

function attachmentsDraftKey(key: string): string {
  return `${COMPOSER_ATTACHMENTS_PREFIX}${key}`
}

function attachmentImageKey(key: string, imageId: string): string {
  return `${COMPOSER_ATTACHMENT_IMAGE_PREFIX}${key}:${imageId}`
}

function parseStoredAttachmentDraft(key: string): StoredAttachmentDraft {
  const raw = safeGet(attachmentsDraftKey(key))
  if (!raw) return { images: [], files: [] }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAttachmentDraft>
    const images = Array.isArray(parsed.images) ? parsed.images.filter((item): item is StoredImageMeta => Boolean(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.mimeType === 'string' && typeof item.width === 'number' && typeof item.height === 'number') : []
    const files = Array.isArray(parsed.files)
      ? parsed.files.filter(
          (item): item is LocalAgentFileAttachment => Boolean(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.path === 'string' && (item.relativePath === null || typeof item.relativePath === 'string') && (item.kind === undefined || item.kind === 'file' || item.kind === 'directory'),
        )
      : []
    return { images, files }
  } catch {
    return { images: [], files: [] }
  }
}

/** 读取草稿附件：图片数据按 id 单独取回，文件只存路径元数据。 */
export function readAgentComposerAttachmentsDraft(key: string): { attachments: LocalAgentImageAttachment[]; files: LocalAgentFileAttachment[] } {
  const stored = parseStoredAttachmentDraft(key)
  const attachments = stored.images
    .map((meta): LocalAgentImageAttachment | null => {
      const dataUrl = safeGet(attachmentImageKey(key, meta.id))
      return dataUrl ? { ...meta, dataUrl } : null
    })
    .filter((item): item is LocalAgentImageAttachment => Boolean(item))
  return { attachments, files: stored.files }
}

/** 写入草稿附件：超出容量预算的图片不落盘（仅本次会话可用），不影响文字与文件引用。 */
export function writeAgentComposerAttachmentsDraft(key: string, attachments: LocalAgentImageAttachment[], files: LocalAgentFileAttachment[]): void {
  const previousIds = parseStoredAttachmentDraft(key).images.map((meta) => meta.id)
  const images: StoredImageMeta[] = []
  let budget = MAX_DRAFT_ATTACHMENT_TOTAL_CHARS
  for (const image of attachments) {
    const dataUrl = image.dataUrl ?? ''
    if (!dataUrl) continue
    if (dataUrl.length > MAX_DRAFT_ATTACHMENT_IMAGE_CHARS || dataUrl.length > budget) continue
    safeSet(attachmentImageKey(key, image.id), dataUrl)
    budget -= dataUrl.length
    images.push({ id: image.id, name: image.name, mimeType: image.mimeType, width: image.width, height: image.height })
  }
  const keptIds = new Set(images.map((meta) => meta.id))
  for (const imageId of previousIds) {
    if (!keptIds.has(imageId)) safeRemove(attachmentImageKey(key, imageId))
  }
  if (images.length === 0 && files.length === 0) {
    safeRemove(attachmentsDraftKey(key))
    return
  }
  safeSet(attachmentsDraftKey(key), JSON.stringify({ images, files } satisfies StoredAttachmentDraft))
}

/** 发送成功/主动清空时连同图片数据一起删掉，避免残留。 */
export function clearAgentComposerAttachmentsDraft(key: string): void {
  for (const meta of parseStoredAttachmentDraft(key).images) safeRemove(attachmentImageKey(key, meta.id))
  safeRemove(attachmentsDraftKey(key))
}

/** 草稿图片与文件跟输入文字一样按「项目 + 会话」保存与恢复。 */
export function useAgentComposerAttachmentsDraft(key: string): readonly [LocalAgentImageAttachment[], Dispatch<SetStateAction<LocalAgentImageAttachment[]>>, LocalAgentFileAttachment[], Dispatch<SetStateAction<LocalAgentFileAttachment[]>>] {
  const [initial] = useState(() => readAgentComposerAttachmentsDraft(key))
  const [attachments, setAttachments] = useState<LocalAgentImageAttachment[]>(initial.attachments)
  const [files, setFiles] = useState<LocalAgentFileAttachment[]>(initial.files)
  const loadedKeyRef = useRef(key)

  useEffect(() => {
    if (loadedKeyRef.current === key) return
    loadedKeyRef.current = key
    const draft = readAgentComposerAttachmentsDraft(key)
    setAttachments(draft.attachments)
    setFiles(draft.files)
  }, [key])

  useEffect(() => {
    const timer = setTimeout(() => writeAgentComposerAttachmentsDraft(key, attachments, files), 250)
    return () => clearTimeout(timer)
  }, [key, attachments, files])

  return [attachments, setAttachments, files, setFiles] as const
}

export interface AgentQuestionAnswerDraft {
  selected: string[]
  draft: string
}

export interface AgentQuestionDraft {
  /** 当前步骤：0..题数-1 是题目，等于题数时是末尾的「补充」步骤。 */
  index: number
  answers: AgentQuestionAnswerDraft[]
  /** 补充步骤里单独写下的一句话：不属于任何一题，提交时随审批结果一起交给 Agent。 */
  supplement?: string
}

function questionDraftKey(approvalId: string): string {
  return `${QUESTION_DRAFT_PREFIX}${approvalId}`
}

/** 题数对不上（新的提问复用旧 id 不可能发生，防御多窗口时序）就当没有存档。 */
export function readAgentQuestionDraft(approvalId: string, questionCount: number): AgentQuestionDraft | null {
  const raw = safeGet(questionDraftKey(approvalId))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<AgentQuestionDraft>
    if (!Array.isArray(parsed.answers) || parsed.answers.length !== questionCount) return null
    const answers = parsed.answers.map((answer) => ({
      selected: Array.isArray(answer?.selected) ? answer.selected.filter((item): item is string => typeof item === 'string') : [],
      draft: typeof answer?.draft === 'string' ? answer.draft : '',
    }))
    const index = typeof parsed.index === 'number' && parsed.index >= 0 && parsed.index <= questionCount ? parsed.index : 0
    // 补充那句话与题数无关：只要是非空字符串就还原。
    const supplement = typeof parsed.supplement === 'string' && parsed.supplement.trim() ? parsed.supplement : undefined
    return { index, answers, ...(supplement === undefined ? {} : { supplement }) }
  } catch {
    return null
  }
}

export function writeAgentQuestionDraft(approvalId: string, draft: AgentQuestionDraft): void {
  safeSet(questionDraftKey(approvalId), JSON.stringify(draft))
}

export function clearAgentQuestionDraft(approvalId: string): void {
  safeRemove(questionDraftKey(approvalId))
}
