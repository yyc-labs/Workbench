import { CornerUpLeft, Folder, GripVertical, Loader2, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
import { type ClipboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import type { LocalAgentFileAttachment, LocalAgentImageAttachment } from '../../../shared/localAgent/types'
import { Textarea } from '../../components/ui/textarea'
import { Tooltip } from '../../components/ui/tooltip'
import { FileIcon } from '../../components/FileIcon'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import type { LocalAgentQueuedMessage } from '../../stores/appStore.types'
import { isProjectPathDragActive, PROJECT_PATH_DRAG_MIME, readProjectPathsFromDataTransfer } from '../code/code.treeDrag'
import { MAX_AGENT_FILES, prepareAttachedPaths, resolveProjectDragPaths } from './agentFiles'
import { compressImageForAgent, imageFilesFromDataTransfer } from './agentImage'
import { isAgentQueueItemUnconfirmed } from '../../lib/agentSendQueueState'

/** 队列项编辑保存的补丁：附件数组缺省即清空。 */
export type AgentQueuedMessageEditPatch = {
  prompt: string
  attachments?: LocalAgentImageAttachment[]
  files?: LocalAgentFileAttachment[]
}

type AgentSendQueueProps = {
  items: LocalAgentQueuedMessage[]
  /** 当前项目路径：拖入文件/项目树引用时据此算相对路径。 */
  projectPath?: string | null
  active: boolean
  /** 输入框是否彻底为空（正文 / 图片 / 文件 / 上下文备注都没有）：空输入框 + 单条队列时，编辑直接回填。 */
  composerEmpty?: boolean
  onSendNow?: (id: string) => void
  onRemove?: (id: string) => void
  onRetry?: (id: string) => void
  onEdit?: (id: string, patch: AgentQueuedMessageEditPatch) => void
  /** 把这条排队内容整个收回输入框（连同附件/文件），不再进入卡片内编辑。 */
  onEditToComposer?: (id: string) => void
  onMove?: (fromId: string, toId: string) => void
}

/**
 * 队列消息正文：只占一行，超出即省略号；真溢出了才挂 Tooltip，悬浮看完整内容。
 * 溢出判断靠 scrollWidth，不靠文本长度——宽度跟着面板宽度变时也准。
 */
function QueuePromptLine({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [truncated, setTruncated] = useState(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setTruncated(element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])

  return (
    <Tooltip content={<span className="block whitespace-pre-wrap break-words">{text}</span>} disabled={!truncated} delayMs={140} interactive={false} className="w-full min-w-0">
      <div ref={ref} className="w-full min-w-0 truncate text-[12px] leading-5 text-[color:var(--color-foreground)]">
        {text}
      </div>
    </Tooltip>
  )
}

/** 输入框上方的排队消息卡：消息内容即主体，动作常显；整行可点收起/展开，折叠开关在卡片顶部居中。 */
export function AgentSendQueue({ items, projectPath, active, composerEmpty = false, onSendNow, onRemove, onRetry, onEdit, onEditToComposer, onMove }: AgentSendQueueProps) {
  const { t } = useI18n()
  const maxImages = useAppStore((s) => s.localAgentConfig.maxImagesPerMessage)
  const [collapsed, setCollapsed] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState('')
  const [editingAttachments, setEditingAttachments] = useState<LocalAgentImageAttachment[]>([])
  const [editingFiles, setEditingFiles] = useState<LocalAgentFileAttachment[]>([])
  const [editError, setEditError] = useState<string | null>(null)
  const [editDragOver, setEditDragOver] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const editRef = useRef<HTMLTextAreaElement | null>(null)

  // 进入编辑时把光标放到文字末尾并滚到末尾，避免在开头插入。
  useEffect(() => {
    if (!editingId) return
    const frame = requestAnimationFrame(() => {
      const element = editRef.current
      if (!element) return
      element.focus()
      element.setSelectionRange(element.value.length, element.value.length)
      element.scrollTop = element.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [editingId])

  // 条目被移除后收起残留的编辑态。
  useEffect(() => {
    if (!editingId) return
    if (!items.some((item) => item.id === editingId)) setEditingId(null)
  }, [editingId, items])

  // 新消息入队时自动展开，保证刚入队的消息可见。
  const prevCountRef = useRef(items.length)
  useEffect(() => {
    if (items.length > prevCountRef.current) setCollapsed(false)
    prevCountRef.current = items.length
  }, [items.length])

  if (items.length === 0) return null

  const anySending = items.some((item) => item.sending)
  const visibleItems = collapsed ? items.slice(0, 1) : items
  // 队列只剩这一条、输入框又是空的：编辑没有需要合并的草稿，直接收回输入框更顺。
  const editToComposerActive = Boolean(onEditToComposer) && composerEmpty && items.length === 1
  const startEdit = (item: LocalAgentQueuedMessage) => {
    if (editToComposerActive && onEditToComposer) {
      onEditToComposer(item.id)
      return
    }
    setEditingId(item.id)
    setEditingText(item.prompt)
    setEditingAttachments(item.attachments ?? [])
    setEditingFiles(item.files ?? [])
    setEditError(null)
  }
  const saveEdit = (item: LocalAgentQueuedMessage) => {
    const next = editingText.trim()
    if (!next && editingAttachments.length === 0 && editingFiles.length === 0) return
    onEdit?.(item.id, {
      prompt: next,
      // 显式带上空数组/undefined：补丁会整体替换附件，避免删掉的附件又回来。
      attachments: editingAttachments.length > 0 ? editingAttachments : undefined,
      files: editingFiles.length > 0 ? editingFiles : undefined,
    })
    setEditingId(null)
    setEditError(null)
    setEditDragOver(false)
  }
  const cancelEdit = () => {
    setEditingId(null)
    setEditError(null)
    setEditDragOver(false)
  }

  const mergeEditFiles = (incoming: LocalAgentFileAttachment[]) => {
    if (incoming.length === 0) return
    const room = MAX_AGENT_FILES - editingFiles.length
    if (room <= 0) {
      setEditError(t('localAgent.fileLimit', { count: String(MAX_AGENT_FILES) }))
      return
    }
    setEditingFiles((previous) => [...previous, ...incoming.slice(0, room)].slice(0, MAX_AGENT_FILES))
  }

  const mergeEditImages = async (files: File[]) => {
    if (files.length === 0) return
    const room = maxImages - editingAttachments.length
    if (room <= 0) {
      setEditError(t('localAgent.imageLimit', { count: String(maxImages) }))
      return
    }
    const compressed = await Promise.all(files.slice(0, room).map((file) => compressImageForAgent(file)))
    const accepted = compressed.filter((item): item is LocalAgentImageAttachment => Boolean(item))
    if (accepted.length === 0) {
      setEditError(t('localAgent.imageUnsupported'))
      return
    }
    setEditError(null)
    setEditingAttachments((previous) => [...previous, ...accepted].slice(0, maxImages))
  }

  /** 路径/图片统一入队：路径走 prepareAttachedPaths（图片自动转压缩），再合并进编辑附件。 */
  const attachResolvedInputs = async (paths: string[], imageFiles: File[]) => {
    try {
      if (paths.length > 0) {
        if (!projectPath) {
          setEditError(t('localAgent.noProject'))
          return
        }
        const existing = new Set(editingFiles.map((file) => file.path))
        const prepared = await prepareAttachedPaths(paths, projectPath, existing)
        mergeEditFiles(prepared.files)
        imageFiles.push(...prepared.imageFiles)
      }
      await mergeEditImages(imageFiles)
    } catch {
      // 路径读取失败不阻断编辑本身。
    }
  }

  /** 编辑态拖入：项目树引用 → 相对路径；系统文件 → 路径或图片；处理完聚焦输入框。 */
  const attachDroppedData = async (data: DataTransfer | null) => {
    if (!data) return
    const imageFiles: File[] = []
    const paths: string[] = []
    const treePaths = data.getData(PROJECT_PATH_DRAG_MIME) ? readProjectPathsFromDataTransfer(data) : []
    if (treePaths.length > 0) {
      if (!projectPath) {
        setEditError(t('localAgent.noProject'))
        return
      }
      paths.push(...resolveProjectDragPaths(projectPath, treePaths))
    } else {
      const droppedFiles = Array.from(data.files ?? [])
      const entries = Array.from(data.items ?? []).map((item) => {
        try {
          return item.webkitGetAsEntry?.() ?? null
        } catch {
          return null
        }
      })
      for (const [index, file] of droppedFiles.entries()) {
        const filePath = window.electronAPI.getPathForFile?.(file) ?? ''
        if (filePath) paths.push(entries[index]?.isDirectory ? `${filePath}/` : filePath)
        else if (file.type.startsWith('image/')) imageFiles.push(file)
      }
    }
    await attachResolvedInputs(paths, imageFiles)
  }

  /** 编辑态粘贴：截图/复制图片走压缩；资源管理器复制的文件按路径入队。 */
  const handleEditPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const data = event.clipboardData
    if (!data) return
    const paths: string[] = []
    for (const file of Array.from(data.files ?? [])) {
      let filePath = ''
      try {
        filePath = window.electronAPI.getPathForFile?.(file) ?? ''
      } catch {
        filePath = ''
      }
      if (filePath) paths.push(filePath)
    }
    // 部分环境剪贴板里的 File 拿不到路径，退回主进程读剪贴板文件列表（与主输入框一致）。
    if (paths.length === 0) {
      for (const filePath of window.electronAPI.readClipboardFilePaths?.() ?? []) {
        if (filePath) paths.push(filePath)
      }
    }
    // 截图常只出现在 items 里，不能只看 files。
    const images = imageFilesFromDataTransfer(data)
    if (paths.length === 0 && images.length === 0) return
    // 带文字的粘贴（如 Office 复制）保留文本默认行为。
    if (paths.length === 0 && data.getData('text/plain').trim()) return
    event.preventDefault()
    event.stopPropagation()
    void attachResolvedInputs(paths, images)
  }

  const interjectHint = () => (!active ? t('localAgent.sendQueue.autoHint') : t('localAgent.sendQueue.sendNowHint'))
  const interjectDisabled = (item: LocalAgentQueuedMessage) => !active || item.sending || anySending
  const toggleCollapsed = () => {
    if (items.length < 2) return
    if (window.getSelection()?.toString()) return
    setCollapsed((current) => !current)
  }

  return (
    <section aria-label={t('localAgent.sendQueue.title')} className="group/queue w-full min-w-0">
      {items.length > 1 ? (
        <div className="mb-1.5 flex justify-center opacity-0 transition-opacity duration-150 group-hover/queue:opacity-100">
          <Tooltip content={t(collapsed ? 'localAgent.sendQueue.expand' : 'localAgent.sendQueue.collapse')} delayMs={120} interactive={false}>
            <button type="button" tabIndex={-1} className="group/toggle flex h-4 w-16 items-center justify-center rounded-full bg-transparent outline-none" onClick={toggleCollapsed} aria-expanded={!collapsed} aria-label={t(collapsed ? 'localAgent.sendQueue.expand' : 'localAgent.sendQueue.collapse')}>
              <span className="block h-1 w-8 rounded-full bg-[color:var(--color-muted-foreground)]/45 transition-colors group-hover/toggle:bg-[color:var(--color-muted-foreground)]/65" />
            </button>
          </Tooltip>
        </div>
      ) : null}
      <div className="overflow-hidden rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)]">
        <div className="max-h-[240px] space-y-0.5 overflow-y-auto px-1.5 pb-1.5 pt-1.5">
          {visibleItems.map((item) => {
            const editing = editingId === item.id
            const dragging = draggingId === item.id
            return (
              <div
                key={item.id}
                draggable={!editing && !item.sending}
                className={cn(
                  'group rounded-[14px] px-2 py-1.5 transition-colors',
                  items.length > 1 ? 'cursor-pointer' : '',
                  dragging ? 'opacity-50' : 'hover:bg-[color:var(--color-accent)]/45',
                  dragOverId === item.id && draggingId !== item.id && 'bg-[color:var(--color-accent)]/45 ring-1 ring-[color:var(--color-primary)]/40',
                )}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', item.id)
                  setDraggingId(item.id)
                }}
                onDragOver={(event) => {
                  if (!draggingId || draggingId === item.id) return
                  event.preventDefault()
                  setDragOverId(item.id)
                }}
                onDragLeave={() => {
                  setDragOverId((current) => (current === item.id ? null : current))
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  if (draggingId && draggingId !== item.id) onMove?.(draggingId, item.id)
                  setDraggingId(null)
                  setDragOverId(null)
                }}
                onDragEnd={() => {
                  setDraggingId(null)
                  setDragOverId(null)
                }}
              >
                {editing ? (
                  <div className="flex items-start gap-1.5">
                    <span className="flex shrink-0 self-center">
                      <GripVertical className="invisible h-3 w-3" strokeWidth={1.8} />
                    </span>
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: 文件拖放区不是可聚焦控件，键盘无需进入 */}
                    <div
                      className={cn('flex min-w-0 flex-1 items-stretch overflow-hidden rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]', editDragOver && 'ring-1 ring-[color:var(--color-primary)]/45')}
                      onDragOver={(event) => {
                        const types = Array.from(event.dataTransfer?.types ?? [])
                        if (!types.includes('Files') && !types.includes(PROJECT_PATH_DRAG_MIME) && !isProjectPathDragActive()) return
                        event.preventDefault()
                        event.stopPropagation()
                        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
                        setEditDragOver(true)
                      }}
                      onDragLeave={(event) => {
                        const next = event.relatedTarget as Node | null
                        if (next && event.currentTarget.contains(next)) return
                        setEditDragOver(false)
                      }}
                      onDrop={(event) => {
                        const data = event.dataTransfer
                        const hasTreePaths = Boolean(data?.getData(PROJECT_PATH_DRAG_MIME))
                        const hasFiles = Array.from(data?.files ?? []).length > 0
                        // 普通文本拖放保留默认行为，只接管文件/项目引用。
                        if (!hasTreePaths && !hasFiles) return
                        event.preventDefault()
                        event.stopPropagation()
                        setEditDragOver(false)
                        // 拖入后聚焦输入框，方便接着写文字。
                        requestAnimationFrame(() => editRef.current?.focus())
                        void attachDroppedData(data)
                      }}
                    >
                      <div className="flex min-w-0 flex-1 flex-col">
                        {editingAttachments.length > 0 || editingFiles.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 border-b border-[color:var(--color-border)]/60 px-2 py-1.5">
                            {editingAttachments.map((attachment) => (
                              <div key={attachment.id} className="relative">
                                <img src={attachment.dataUrl} alt={attachment.name} className="h-8 w-8 rounded-[6px] border border-[color:var(--color-border)] object-cover" draggable={false} />
                                <button
                                  type="button"
                                  className="absolute -right-1 -top-1 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] text-[color:var(--color-muted-foreground)] shadow-[0_2px_6px_rgba(0,0,0,0.12)] transition-colors hover:text-[color:var(--color-foreground)]"
                                  onClick={() => setEditingAttachments((previous) => previous.filter((item) => item.id !== attachment.id))}
                                  aria-label={t('localAgent.removeImage')}
                                  title={t('localAgent.removeImage')}
                                >
                                  <X className="h-2.5 w-2.5" strokeWidth={2.4} />
                                </button>
                              </div>
                            ))}
                            {editingFiles.map((file) => (
                              <span key={file.id} className="inline-flex max-w-[180px] items-center gap-1 rounded-full bg-[color:var(--color-accent)]/60 px-1.5 py-0.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]" title={file.path}>
                                {file.kind === 'directory' ? <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} /> : <FileIcon path={file.relativePath ?? file.name} className="h-3.5 w-3.5 shrink-0" />}
                                <span className="truncate">
                                  {file.name}
                                  {file.kind === 'directory' ? '/' : ''}
                                </span>
                                <button
                                  type="button"
                                  className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                                  onClick={() => setEditingFiles((previous) => previous.filter((item) => item.id !== file.id))}
                                  aria-label={t('localAgent.removeFile')}
                                  title={t('localAgent.removeFile')}
                                >
                                  <X className="h-2.5 w-2.5" strokeWidth={2.4} />
                                </button>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <Textarea
                          ref={editRef}
                          autoFocus
                          value={editingText}
                          onChange={(event) => setEditingText(event.target.value)}
                          onPaste={handleEditPaste}
                          rows={2}
                          textSize="sm"
                          className="min-h-[48px] min-w-0 flex-1 resize-none rounded-none border-0 p-2.5 text-[11.5px] shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                              event.preventDefault()
                              saveEdit(item)
                            } else if (event.key === 'Escape') {
                              cancelEdit()
                            }
                          }}
                        />
                        {editError ? <div className="px-2.5 pb-1.5 text-[10px] leading-4 text-[color:var(--color-destructive)]">{editError}</div> : null}
                      </div>
                      <div className="flex w-14 shrink-0 flex-col border-l border-[color:var(--color-border)]">
                        <button type="button" className="flex-1 rounded-none bg-[color:var(--color-primary)] text-[11px] font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)]" onClick={() => saveEdit(item)}>
                          {t('localAgent.sendQueue.save')}
                        </button>
                        <button type="button" className="flex-1 rounded-none border-t border-[color:var(--color-border)] text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={cancelEdit}>
                          {t('localAgent.sendQueue.cancel')}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-1.5">
                    {/* biome-ignore lint/a11y/useSemanticElements: 内容需保持文本可选中复制，折叠另有键盘入口（顶部把手） */}
                    <div
                      role="button"
                      tabIndex={items.length > 1 ? 0 : -1}
                      aria-disabled={items.length < 2 ? true : undefined}
                      className="flex min-w-0 flex-1 items-start gap-1.5 rounded-[10px] text-left outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-primary)]/40"
                      onClick={toggleCollapsed}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        toggleCollapsed()
                      }}
                    >
                      <span className="flex shrink-0 self-center">
                        <GripVertical className="h-3 w-3 text-[color:var(--color-muted-foreground)]/50 opacity-60 transition-opacity group-hover:opacity-100" strokeWidth={1.8} />
                      </span>
                      {/* 列方向 flex：把 Tooltip 的 inline-flex 触发器变成 flex 子项，避免行内基线把首行字高撑出多余留白，拖拽手柄才能对着正文居中。 */}
                      <div className="flex min-w-0 flex-1 flex-col">
                        <QueuePromptLine text={item.prompt || t(item.attachments?.length ? 'localAgent.sendQueue.imageOnly' : 'localAgent.sendQueue.filesOnly')} />
                        {item.attachments?.length ? (
                          <div className="mt-1 flex gap-1">
                            {item.attachments.map((attachment) => (
                              <img key={attachment.id} src={attachment.dataUrl} alt={attachment.name} className="h-6 w-6 rounded-[5px] border border-[color:var(--color-border)] object-cover" draggable={false} />
                            ))}
                          </div>
                        ) : null}
                        {item.files?.length ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {item.files.map((file) => (
                              <span key={file.id} className="inline-flex max-w-[160px] items-center gap-1 rounded-full bg-[color:var(--color-card)]/60 px-1.5 py-0.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]" title={file.path}>
                                {file.kind === 'directory' ? <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} /> : <FileIcon path={file.relativePath ?? file.name} className="h-3.5 w-3.5 shrink-0" />}
                                <span className="truncate">
                                  {file.name}
                                  {file.kind === 'directory' ? '/' : ''}
                                </span>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {item.error ? (
                          <div className="mt-0.5 text-[10px] leading-4 text-[color:var(--color-destructive)]">
                            {/* 「已受理未确认」不是发送失败：worker 可能稍后才把这条写进对话，提示成重试/移出即可。 */}
                            {isAgentQueueItemUnconfirmed(item) ? t('localAgent.sendQueue.injectUnconfirmed') : t('localAgent.sendQueue.failed', { error: item.error })}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {item.sending ? (
                        <span className="inline-flex items-center gap-1 px-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">
                          <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
                          {t('localAgent.sendQueue.sending')}
                        </span>
                      ) : (
                        <>
                          {item.error && onRetry ? (
                            <button type="button" className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onRetry(item.id)}>
                              <RotateCcw className="h-3 w-3" strokeWidth={1.9} />
                              {t('localAgent.sendQueue.retry')}
                            </button>
                          ) : onSendNow ? (
                            <Tooltip content={interjectHint()} delayMs={120} interactive={false}>
                              <button
                                type="button"
                                className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-40"
                                disabled={interjectDisabled(item)}
                                onClick={() => onSendNow(item.id)}
                              >
                                <CornerUpLeft className="h-3 w-3" strokeWidth={1.9} />
                                {t('localAgent.sendQueue.interject')}
                              </button>
                            </Tooltip>
                          ) : null}
                          {onEdit ? (
                            <Tooltip content={t(editToComposerActive ? 'localAgent.sendQueue.editToComposer' : 'localAgent.sendQueue.edit')} delayMs={120} interactive={false}>
                              <button
                                type="button"
                                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                                onClick={() => startEdit(item)}
                                aria-label={t(editToComposerActive ? 'localAgent.sendQueue.editToComposer' : 'localAgent.sendQueue.edit')}
                              >
                                <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
                              </button>
                            </Tooltip>
                          ) : null}
                          {onRemove ? (
                            <Tooltip content={t('localAgent.sendQueue.remove')} delayMs={120} interactive={false}>
                              <button
                                type="button"
                                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive)]/10 hover:text-[color:var(--color-destructive)]"
                                onClick={() => onRemove(item.id)}
                                aria-label={t('localAgent.sendQueue.remove')}
                              >
                                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                              </button>
                            </Tooltip>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
