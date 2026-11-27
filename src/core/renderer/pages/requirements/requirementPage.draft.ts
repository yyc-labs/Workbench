import type { RequirementImageAttachment, RequirementPathReference } from './requirement.imagePaste'
import { requirementPathReferenceLink } from './requirement.inlineRef'

/**
 * 输入框草稿：只剩正文文本，图片与路径引用都以 Markdown 标识写在正文里（位置即用户摆放的位置）。
 * 老草稿里独立的 images/files 列表会在读取时拼回正文末尾，不让用户丢引用。
 */
export type RequirementComposerDraft = {
  text: string
}

/** 一次发送要落地的两件事：喂给 AI 的纯文本描述，与写进需求文件的正文（含附件引用）。 */
export type RequirementComposeDraft = {
  prompt: string
  contentMd: string
}

/** 中间查看区的一个视图：文件预览、某条需求的正文，或一次 AI 生成的失败选择区（后者的数据只在内存里，刷新不落历史）。 */
export type RequirementViewTarget = { kind: 'file'; id: string; label: string } | { kind: 'requirement'; id: string; label: string } | { kind: 'aiDraft'; id: string; label: string }

/**
 * 输入框上方的暂存队列条目：被「编辑需求/取回别的草稿」挤下去的一份正文。
 * 带 requirementId 的条目取回时会直接回到那条需求的编辑态。
 */
export type RequirementComposerQueueItem = { id: string; text: string; requirementId: string | null }

const DRAFT_KEY_PREFIX = 'app:requirements-composer:'
const QUEUE_KEY_PREFIX = 'app:requirements-composer-queue:'
const HISTORY_KEY_PREFIX = 'app:requirements-view-history:'
const ACTIVE_KEY_PREFIX = 'app:requirements-view-active:'
const HISTORY_LIMIT = 8
const QUEUE_LIMIT = 6

type StorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage
  const candidate = (globalThis as { localStorage?: StorageLike }).localStorage
  return candidate ?? null
}

function isImageAttachment(value: unknown): value is RequirementImageAttachment {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.relativePath === 'string' && typeof item.name === 'string' && typeof item.markdownRef === 'string'
}

function isPathReference(value: unknown): value is RequirementPathReference {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.kind !== 'file' && item.kind !== 'directory') return false
  return typeof item.relativePath === 'string' && typeof item.name === 'string'
}

function isViewTarget(value: unknown): value is RequirementViewTarget {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.kind !== 'file' && item.kind !== 'requirement') return false
  return typeof item.id === 'string' && typeof item.label === 'string'
}

/** 老草稿的图片/路径列表 → 正文末尾的 Markdown 标识块。 */
function legacyReferenceBlock(images: readonly RequirementImageAttachment[], files: readonly RequirementPathReference[]): string {
  const refs = [...images.map((image) => image.markdownRef.trim()), ...files.map((reference) => requirementPathReferenceLink(reference).trim())].filter(Boolean)
  if (refs.length === 0) return ''
  return refs.join('\n')
}

function mergeLegacyReferences(text: string, block: string): string {
  if (!block) return text
  if (!text.trim()) return `${block}\n`
  return `${text.trimEnd()}\n\n${block}\n`
}

export function readComposerDraft(projectId: string, storage?: StorageLike): RequirementComposerDraft | null {
  if (!projectId) return null
  const store = resolveStorage(storage)
  if (!store) return null
  const raw = store.getItem(`${DRAFT_KEY_PREFIX}${projectId}`)
  if (!raw) return null

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const item = parsed as Record<string, unknown>
    const text = typeof item.text === 'string' ? item.text : ''
    const images = Array.isArray(item.images) ? item.images.filter(isImageAttachment) : []
    const files = Array.isArray(item.files) ? item.files.filter(isPathReference) : []
    const merged = mergeLegacyReferences(text, legacyReferenceBlock(images, files))
    if (!merged.trim()) return null
    return { text: merged }
  } catch {
    return null
  }
}

export function writeComposerDraft(projectId: string, draft: RequirementComposerDraft, storage?: StorageLike): void {
  if (!projectId) return
  const store = resolveStorage(storage)
  if (!store) return
  const key = `${DRAFT_KEY_PREFIX}${projectId}`
  if (!draft.text.trim()) {
    store.removeItem(key)
    return
  }
  store.setItem(key, JSON.stringify(draft))
}

export function clearComposerDraft(projectId: string, storage?: StorageLike): void {
  if (!projectId) return
  const store = resolveStorage(storage)
  store?.removeItem(`${DRAFT_KEY_PREFIX}${projectId}`)
}

function isQueueItem(value: unknown): value is RequirementComposerQueueItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (typeof item.id !== 'string' || typeof item.text !== 'string' || !item.text.trim()) return false
  return item.requirementId === null || typeof item.requirementId === 'string'
}

export function readComposerQueue(projectId: string, storage?: StorageLike): RequirementComposerQueueItem[] {
  if (!projectId) return []
  const store = resolveStorage(storage)
  if (!store) return []
  const raw = store.getItem(`${QUEUE_KEY_PREFIX}${projectId}`)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isQueueItem)
  } catch {
    return []
  }
}

/** 队列按暂存先后排列（队首最早），超上限丢弃最早的一条；空文本不落队。 */
export function writeComposerQueue(projectId: string, items: readonly RequirementComposerQueueItem[], storage?: StorageLike): RequirementComposerQueueItem[] {
  if (!projectId) return [...items]
  const store = resolveStorage(storage)
  const next = items.filter((item) => item.text.trim()).slice(-QUEUE_LIMIT)
  const key = `${QUEUE_KEY_PREFIX}${projectId}`
  if (next.length === 0) {
    store?.removeItem(key)
    return next
  }
  store?.setItem(key, JSON.stringify(next))
  return next
}

export function readViewHistory(projectId: string, storage?: StorageLike): RequirementViewTarget[] {
  if (!projectId) return []
  const store = resolveStorage(storage)
  if (!store) return []
  const raw = store.getItem(`${HISTORY_KEY_PREFIX}${projectId}`)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isViewTarget)
  } catch {
    return []
  }
}

/**
 * 最近查看的视图：只在没出现过时追加到末尾，已存在的原样返回。
 * 标签顺序因此恒定（点一下不会跳到最前）；就是一个 FIFO 队列，超过上限丢弃最早进来的一条，
 * 不区分文件还是需求。
 */
export function pushViewHistory(projectId: string, target: RequirementViewTarget, storage?: StorageLike): RequirementViewTarget[] {
  const current = readViewHistory(projectId, storage)
  if (current.some((item) => item.kind === target.kind && item.id === target.id)) return current
  const next = [...current, target].slice(-HISTORY_LIMIT)
  const store = resolveStorage(storage)
  if (projectId && store) store.setItem(`${HISTORY_KEY_PREFIX}${projectId}`, JSON.stringify(next))
  return next
}

export function removeViewHistoryItem(projectId: string, target: RequirementViewTarget, storage?: StorageLike): RequirementViewTarget[] {
  const store = resolveStorage(storage)
  const next = readViewHistory(projectId, storage).filter((item) => !(item.kind === target.kind && item.id === target.id))
  if (projectId && store) store.setItem(`${HISTORY_KEY_PREFIX}${projectId}`, JSON.stringify(next))
  return next
}

/** 关闭所有标签：整条历史与激活记录一并清掉，下次进页面不再恢复。 */
export function clearViewHistory(projectId: string, storage?: StorageLike): void {
  if (!projectId) return
  const store = resolveStorage(storage)
  store?.removeItem(`${HISTORY_KEY_PREFIX}${projectId}`)
  store?.removeItem(`${ACTIVE_KEY_PREFIX}${projectId}`)
}

/** 当前激活的标签：历史顺序恒定（追加不重排），「最后看的」不等于「最后进来的」，只能单独落盘。 */
export function readActiveView(projectId: string, storage?: StorageLike): RequirementViewTarget | null {
  if (!projectId) return null
  const store = resolveStorage(storage)
  if (!store) return null
  const raw = store.getItem(`${ACTIVE_KEY_PREFIX}${projectId}`)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isViewTarget(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** aiDraft 只在内存、不落历史，切到它时保持上一次落盘的激活项不动；传 null 表示显式清除。 */
export function writeActiveView(projectId: string, target: RequirementViewTarget | null, storage?: StorageLike): void {
  if (!projectId) return
  const store = resolveStorage(storage)
  if (!store) return
  const key = `${ACTIVE_KEY_PREFIX}${projectId}`
  if (!target) {
    store.removeItem(key)
    return
  }
  if (target.kind === 'aiDraft') return
  store.setItem(key, JSON.stringify(target))
}
