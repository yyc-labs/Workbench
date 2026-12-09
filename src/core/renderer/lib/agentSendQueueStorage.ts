import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment } from '../../shared/localAgent/types'
import type { LocalAgentQueuedMessage } from '../stores/appStore.types'
import { AGENT_DEMO_QUEUE_KEY } from './agentDemo'
import { isAgentQueueItemUnconfirmed } from './agentSendQueueState'

/** 输入框待发送队列按「项目 + 会话」落本地存储：界面刷新、重启后还能看到并继续排队发送。 */
const SEND_QUEUE_STORAGE_KEY = 'yworkbench:agent-send-queue:v1'
/** localStorage 容量有限：单图与总量都设上限，放不下的图片不落盘，文字与文件引用照常保存。 */
const MAX_IMAGE_CHARS = 800_000
const MAX_IMAGE_TOTAL_CHARS = 1_500_000

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

function writeSnapshot(value: Record<string, LocalAgentQueuedMessage[]>): boolean {
  try {
    window.localStorage.setItem(SEND_QUEUE_STORAGE_KEY, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function sanitizeImageAttachments(value: unknown): LocalAgentImageAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: LocalAgentImageAttachment[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Partial<LocalAgentImageAttachment>
    if (typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.mimeType !== 'string' || typeof item.dataUrl !== 'string' || typeof item.width !== 'number' || typeof item.height !== 'number') continue
    items.push({ id: item.id, name: item.name, mimeType: item.mimeType, width: item.width, height: item.height, dataUrl: item.dataUrl, ...(typeof item.path === 'string' ? { path: item.path } : {}) })
  }
  return items.length > 0 ? items : undefined
}

function sanitizeFileAttachments(value: unknown): LocalAgentFileAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: LocalAgentFileAttachment[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Partial<LocalAgentFileAttachment>
    if (typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.path !== 'string') continue
    const kind = item.kind === 'directory' || item.kind === 'file' ? item.kind : undefined
    items.push({
      id: item.id,
      name: item.name,
      path: item.path,
      relativePath: typeof item.relativePath === 'string' ? item.relativePath : null,
      ...(typeof item.size === 'number' ? { size: item.size } : {}),
      ...(kind ? { kind } : {}),
    })
  }
  return items.length > 0 ? items : undefined
}

/** 上下文备注（浏览器标签 / 网页标注）：纯文本，随队列一起落盘，刷新后仍能看向同一张标签。 */
function sanitizeContextNotes(value: unknown): LocalAgentContextNote[] | undefined {
  if (!Array.isArray(value)) return undefined
  const notes: LocalAgentContextNote[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Partial<LocalAgentContextNote>
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || typeof item.text !== 'string') continue
    const kind = item.kind === 'browser-tab' || item.kind === 'browser-annotation' ? item.kind : 'other'
    notes.push({ id: item.id, kind, title: item.title.slice(0, 200), text: item.text.slice(0, 4_000) })
  }
  return notes.length > 0 ? notes : undefined
}

function sanitizeQueuedMessage(value: unknown): LocalAgentQueuedMessage | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<LocalAgentQueuedMessage>
  if (typeof item.id !== 'string' || typeof item.projectId !== 'string' || typeof item.threadId !== 'string' || typeof item.modelId !== 'string' || typeof item.prompt !== 'string' || typeof item.createdAt !== 'number') return null
  const attachments = sanitizeImageAttachments(item.attachments)
  const files = sanitizeFileAttachments(item.files)
  const contextNotes = sanitizeContextNotes(item.contextNotes)
  return {
    id: item.id,
    projectId: item.projectId,
    threadId: item.threadId,
    modelId: item.modelId,
    prompt: item.prompt,
    createdAt: item.createdAt,
    // 「已受理未确认」只对当时那一轮有意义：应用重启后插话早就随 run 结束了，别再拦住队列。
    ...(typeof item.error === 'string' && !isAgentQueueItemUnconfirmed(item) ? { error: item.error } : {}),
    ...(attachments ? { attachments } : {}),
    ...(files ? { files } : {}),
    ...(contextNotes ? { contextNotes } : {}),
  }
}

export function loadPersistedAgentSendQueue(): Record<string, LocalAgentQueuedMessage[]> {
  const raw = safeGet(SEND_QUEUE_STORAGE_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const queue: Record<string, LocalAgentQueuedMessage[]> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (key === AGENT_DEMO_QUEUE_KEY || !Array.isArray(value)) continue
      const items = value.map(sanitizeQueuedMessage).filter((item): item is LocalAgentQueuedMessage => item !== null)
      if (items.length > 0) queue[key] = items
    }
    return queue
  } catch {
    return {}
  }
}

/** 全量重写队列快照；运行期字段（sending/sendingAt/steerMessageId）与演示队列不落盘。 */
export function persistAgentSendQueue(queue: Record<string, LocalAgentQueuedMessage[]>): void {
  if (typeof window === 'undefined') return
  const snapshot = buildSnapshot(queue, true)
  if (Object.keys(snapshot).length === 0) {
    safeRemove(SEND_QUEUE_STORAGE_KEY)
    return
  }
  if (writeSnapshot(snapshot)) return
  // 配额不足时退化为不带图片的快照，至少保证文字/文件消息刷新后还在。
  const fallback = buildSnapshot(queue, false)
  if (Object.keys(fallback).length === 0) safeRemove(SEND_QUEUE_STORAGE_KEY)
  else writeSnapshot(fallback)
}

function buildSnapshot(queue: Record<string, LocalAgentQueuedMessage[]>, keepImages: boolean): Record<string, LocalAgentQueuedMessage[]> {
  let budget = MAX_IMAGE_TOTAL_CHARS
  const stored: Record<string, LocalAgentQueuedMessage[]> = {}
  for (const [key, list] of Object.entries(queue)) {
    if (key === AGENT_DEMO_QUEUE_KEY) continue
    const items: LocalAgentQueuedMessage[] = []
    for (const item of list) {
      const attachments: LocalAgentImageAttachment[] = []
      if (keepImages) {
        for (const attachment of item.attachments ?? []) {
          const dataUrl = attachment.dataUrl ?? ''
          if (!dataUrl || dataUrl.length > MAX_IMAGE_CHARS || dataUrl.length > budget) continue
          budget -= dataUrl.length
          attachments.push(attachment)
        }
      }
      const imagesDropped = (item.attachments?.length ?? 0) > 0 && attachments.length === 0
      const files = item.files?.length ? item.files : undefined
      const contextNotes = item.contextNotes?.length ? item.contextNotes : undefined
      // 纯图片消息的图片放不进存储时不落盘，避免刷新后变成空消息被误发。
      if (!item.prompt.trim() && imagesDropped && !files && !contextNotes) continue
      items.push({ ...item, attachments: attachments.length > 0 ? attachments : undefined, files, contextNotes, sending: undefined, sendingAt: undefined, steerMessageId: undefined })
    }
    if (items.length > 0) stored[key] = items
  }
  return stored
}
