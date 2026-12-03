import { AlertCircle, ArrowUp, Clock3, FileText, Folder, FolderOpen, GripVertical, Loader2, Pencil, Plus, Square, X } from 'lucide-react'
import { type DragEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LocalAgentCommandPolicy, LocalAgentContextBreakdown, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentSendWhileRunning } from '../../../shared/localAgent/types'
import { Select, type SelectOption } from '../../components/ui/select'
import { Textarea } from '../../components/ui/textarea'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import type { LocalAgentQueuedMessage } from '../../stores/appStore.types'
import { isProjectPathDragActive, PROJECT_PATH_DRAG_MIME, readProjectPathsFromDataTransfer } from '../code/code.treeDrag'
import { AgentApprovalMode, type AgentApprovalPreset } from './AgentApprovalMode'
import { AgentImageLightbox, type AgentImagePreviewState } from './AgentImageLightbox'
import { imageFilesFromDataTransfer } from './agentImage'

type AgentComposerProps = {
  projectName: string
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  /** 粘贴/拖入的图片（已预压缩）：发送时随消息落盘。 */
  attachments?: LocalAgentImageAttachment[]
  onAttachFiles?: (files: File[]) => void
  onRemoveAttachment?: (id: string) => void
  /** 粘贴/拖入的文件（只记路径）：项目内传相对路径，项目外本次运行只读放行。 */
  fileAttachments?: LocalAgentFileAttachment[]
  onAttachFilePaths?: (paths: string[]) => void
  /** 从项目文件树拖入（相对路径、目录带尾斜杠）：由页面拼成绝对路径后再走文件附件管道。 */
  onAttachProjectPaths?: (relativePaths: string[]) => void
  /** 项目名同一行的右侧运行摘要（步数 / 改动数等）。 */
  runMeta?: string | null
  /** 递增 token：外部把内容填入输入框后请求聚焦光标到末尾（如编辑历史消息）。 */
  focusRequestToken?: number
  /** 点击已附加的文件/文件夹：由页面决定打开右 rail 预览或定位。 */
  onOpenAttachmentFile?: (file: LocalAgentFileAttachment) => void
  onRemoveFile?: (id: string) => void
  /** 运行中发送：默认排队，等当前 run 结束后自动发送。 */
  queuedMessages?: LocalAgentQueuedMessage[]
  sendWhileRunning?: LocalAgentSendWhileRunning
  onQueuedSendNow?: (id: string) => void
  onQueuedRemove?: (id: string) => void
  onQueuedRetry?: (id: string) => void
  onQueuedEdit?: (id: string, prompt: string) => void
  onQueuedMove?: (fromId: string, toId: string) => void
  modelId: string
  modelOptions: SelectOption[]
  onModelChange: (modelId: string) => void
  onManageModels: () => void
  onOpenCapabilities: () => void
  active: boolean
  busy: boolean
  error: string | null
  autoFocus?: boolean
  disabled?: boolean
  disabledHint?: string
  /** 最近一次模型调用的上下文占用（tokens）；无数据时不显示用量。 */
  contextTokens?: number | null
  /** 本次真正生效的上下文上限（tokens）；由 resolveLocalAgentContextBudget 从名义窗口派生，与主进程裁剪同源。 */
  contextBudget?: number
  /** 最近一次请求实际送出的消息条数 / 消息总条数；被裁剪时不相等。 */
  sentMessages?: number
  totalMessages?: number
  /** 最近一次模型调用的上下文构成；无数据时只显示简单用量。 */
  contextBreakdown?: LocalAgentContextBreakdown | null
  /** 手动压缩入口（上下文卡片的按钮）。 */
  onCompressContext?: () => void
  compressingContext?: boolean
  canCompressContext?: boolean
  /** 命令审批模式（输入框内的三档预设）；对下一条消息生效。 */
  approvalPolicy?: LocalAgentCommandPolicy
  onApprovalPolicyChange?: (policy: AgentApprovalPreset) => void
  /** 演示模式：不绑定真实模型，隐藏模型选择，发送只进入队列。 */
  demoMode?: boolean
  /** 队列头部右侧的状态文案覆盖（演示场景用）。 */
  queueModeText?: string
  /** 输入框占位文案覆盖（演示场景用）。 */
  placeholderOverride?: string
}

function formatTokenCount(value: number): string {
  if (value < 1000) return String(value)
  const k = value / 1000
  return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`
}

const CONTEXT_SEGMENTS = [
  { key: 'systemPrompt', tone: 'bg-[color:var(--color-muted-foreground)]/35' },
  { key: 'tools', tone: 'bg-[color:var(--color-muted-foreground)]/55' },
  { key: 'messages', tone: 'bg-[color:var(--color-foreground)]/60' },
  { key: 'currentInput', tone: 'bg-[color:var(--color-foreground)]/35' },
  { key: 'other', tone: 'bg-[color:var(--color-muted-foreground)]/20' },
] as const satisfies ReadonlyArray<{ key: Exclude<keyof LocalAgentContextBreakdown, 'inputTokens'>; tone: string }>

const CONTEXT_CARD_WIDTH = 264

type ContextCardAnchor = { bottom: number; right?: number; left?: number }

function formatContextPercent(value: number, total: number): string {
  if (total <= 0 || value <= 0) return '0%'
  const percent = (value / total) * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

type ContextCompressProps = {
  onCompress?: () => void
  compressing?: boolean
  canCompress?: boolean
}

function ContextBreakdownCard({ breakdown, total, percent, anchor, sent, sentOf, onCompress, compressing = false, canCompress = false }: { breakdown: LocalAgentContextBreakdown; total: number; percent: number; anchor: ContextCardAnchor; sent?: number; sentOf?: number } & ContextCompressProps) {
  const { t } = useI18n()
  return (
    <div
      data-agent-context-card=""
      role="dialog"
      aria-label={t('localAgent.context.title')}
      className="fixed z-[10010] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-3 text-left shadow-[var(--shadow-popover)] backdrop-blur-[14px]"
      style={{ width: CONTEXT_CARD_WIDTH, ...anchor }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.context.title')}</span>
        <span className="text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{percent}%</span>
      </div>
      <div className="mt-2.5 flex h-1 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
        {CONTEXT_SEGMENTS.map((segment) => {
          const tokens = breakdown[segment.key]
          if (tokens <= 0) return null
          return <span key={segment.key} className={segment.tone} style={{ width: `${(tokens / Math.max(breakdown.inputTokens, 1)) * 100}%` }} />
        })}
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {CONTEXT_SEGMENTS.map((segment) => (
          <div key={segment.key} className="flex items-center justify-between gap-2 text-[11px] leading-4">
            <span className="inline-flex items-center gap-1.5 text-[color:var(--color-foreground)]">
              <span className={`h-1.5 w-1.5 rounded-full ${segment.tone}`} />
              {t(`localAgent.context.${segment.key}`)}
            </span>
            <span className="tabular-nums text-[color:var(--color-muted-foreground)]">{formatContextPercent(breakdown[segment.key], total)}</span>
          </div>
        ))}
      </div>
      {sent !== undefined && sentOf !== undefined && sent < sentOf ? <div className="mt-2 text-[11px] leading-4 text-[color:var(--color-warning)]">{t('localAgent.context.sentMessages', { sent: String(sent), total: String(sentOf) })}</div> : null}
      {onCompress ? (
        <button
          type="button"
          className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[10px] bg-[color:var(--color-accent)] text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/75 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!canCompress || compressing}
          onClick={onCompress}
        >
          {compressing ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} /> : null}
          {compressing ? t('localAgent.context.compressing') : t('localAgent.context.compress')}
        </button>
      ) : null}
    </div>
  )
}

function ContextMeter({ used, total, breakdown, sent, sentOf, onCompress, compressing, canCompress }: { used: number; total: number; breakdown?: LocalAgentContextBreakdown | null; sent?: number; sentOf?: number } & ContextCompressProps) {
  const { t } = useI18n()
  const percent = Math.min(100, Math.max(0, Math.round((used / Math.max(total, 1)) * 100)))
  const tone = percent >= 95 ? 'var(--color-destructive)' : percent >= 80 ? 'var(--color-warning)' : 'var(--color-muted-foreground)'
  const hasBreakdown = Boolean(breakdown && breakdown.inputTokens > 0)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<ContextCardAnchor | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const rect = triggerRef.current.getBoundingClientRect()
    const overflowLeft = rect.right - CONTEXT_CARD_WIDTH < 8
    setAnchor({
      bottom: window.innerHeight - rect.top + 8,
      ...(overflowLeft ? { left: 8 } : { right: Math.max(8, window.innerWidth - rect.right) }),
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (triggerRef.current?.contains(target) || target.closest('[data-agent-context-card]')) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-1.5 transition-colors hover:bg-[color:var(--color-accent)]/60"
        aria-label={t('localAgent.context.title')}
        aria-expanded={hasBreakdown ? open : undefined}
        title={hasBreakdown ? undefined : t('localAgent.contextUsage', { used: formatTokenCount(used), total: formatTokenCount(total), percent: String(percent) })}
        onClick={() => hasBreakdown && setOpen((current) => !current)}
      >
        <span className="h-1 w-9 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
          <span className="block h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(percent, 6)}%`, background: tone }} />
        </span>
        <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">
          {formatTokenCount(used)}/{formatTokenCount(total)}
        </span>
      </button>
      {open && hasBreakdown && breakdown && anchor ? createPortal(<ContextBreakdownCard breakdown={breakdown} total={total} percent={percent} anchor={anchor} sent={sent} sentOf={sentOf} onCompress={onCompress} compressing={compressing} canCompress={canCompress} />, document.body) : null}
    </>
  )
}

export function AgentComposer({
  projectName,
  value,
  onChange,
  onSend,
  onStop,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  fileAttachments = [],
  onAttachFilePaths,
  onAttachProjectPaths,
  runMeta,
  focusRequestToken = 0,
  onOpenAttachmentFile,
  onRemoveFile,
  modelId,
  modelOptions,
  onModelChange,
  onManageModels,
  onOpenCapabilities,
  queuedMessages = [],
  sendWhileRunning = 'queue',
  onQueuedSendNow,
  onQueuedRemove,
  onQueuedRetry,
  onQueuedEdit,
  onQueuedMove,
  active,
  busy,
  error,
  autoFocus = false,
  disabled = false,
  disabledHint,
  contextTokens = null,
  contextBudget,
  sentMessages,
  totalMessages,
  contextBreakdown = null,
  onCompressContext,
  compressingContext = false,
  canCompressContext = false,
  approvalPolicy,
  onApprovalPolicyChange,
  demoMode = false,
  queueModeText,
  placeholderOverride,
}: AgentComposerProps) {
  const { t } = useI18n()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null)
  const [editingQueuedText, setEditingQueuedText] = useState('')
  const [draggingQueuedId, setDraggingQueuedId] = useState<string | null>(null)
  const [dragOverQueuedId, setDragOverQueuedId] = useState<string | null>(null)
  const [fileDragActive, setFileDragActive] = useState(false)
  const dragOverLoggedRef = useRef(false)
  const [imagePreview, setImagePreview] = useState<AgentImagePreviewState | null>(null)
  const queuedEditRef = useRef<HTMLTextAreaElement | null>(null)

  // 进入编辑时把光标放到文字末尾并滚到末尾，避免在开头插入。
  useEffect(() => {
    if (!editingQueuedId) return
    const frame = requestAnimationFrame(() => {
      const element = queuedEditRef.current
      if (!element) return
      element.focus()
      element.setSelectionRange(element.value.length, element.value.length)
      element.scrollTop = element.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [editingQueuedId])
  const saveQueuedEdit = (item: LocalAgentQueuedMessage) => {
    const next = editingQueuedText.trim()
    if (!next && !item.attachments?.length && !item.files?.length) return
    onQueuedEdit?.(item.id, next)
    setEditingQueuedId(null)
  }
  const anyQueuedSending = queuedMessages.some((item) => item.sending)
  const canSend = Boolean(value.trim() || attachments.length || fileAttachments.length) && !busy && !disabled && (demoMode || (Boolean(modelId) && modelOptions.length > 0))
  const queueActionLabel = active && sendWhileRunning === 'interject' && attachments.length === 0 && fileAttachments.length === 0 ? t('localAgent.sendQueue.sendNow') : t('localAgent.sendQueue.send')

  const handleFileDrop = (event: DragEvent<HTMLDivElement>) => {
    const data = event.dataTransfer
    if (!data || disabled) return
    console.log('[agent-drop] composer drop', {
      disabled,
      types: Array.from(data.types),
      customPayload: data.getData(PROJECT_PATH_DRAG_MIME).length,
      fileCount: Array.from(data.files ?? []).length,
    })
    // 树拖拽的自定义 MIME 在 dragover 阶段可能读不到 types，统一在 drop 阶段按载荷分流。
    const encodedProjectPaths = data.getData(PROJECT_PATH_DRAG_MIME)
    if (encodedProjectPaths) {
      event.preventDefault()
      event.stopPropagation()
      setFileDragActive(false)
      const projectPaths = readProjectPathsFromDataTransfer(data)
      if (projectPaths.length > 0) {
        if (!onAttachProjectPaths) console.warn('[agent-drop] onAttachProjectPaths is not wired for this composer')
        onAttachProjectPaths?.(projectPaths)
      }
      return
    }
    const droppedFiles = Array.from(data.files)
    if (droppedFiles.length === 0) {
      // 普通文本/内部拖拽：不拦截，保留浏览器默认行为。
      setFileDragActive(false)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setFileDragActive(false)
    const imageFiles: File[] = []
    const paths: string[] = []
    const entries = Array.from(data.items ?? []).map((item) => {
      try {
        return item.webkitGetAsEntry?.() ?? null
      } catch {
        return null
      }
    })
    for (const [index, file] of droppedFiles.entries()) {
      const filePath = window.electronAPI.getPathForFile?.(file) ?? ''
      // 系统拖入的目录同样带尾斜杠：与树拖拽共用「目录」约定，交给页面按目录挂载。
      if (filePath) paths.push(entries[index]?.isDirectory ? `${filePath}/` : filePath)
      else if (file.type.startsWith('image/')) imageFiles.push(file)
    }
    if (imageFiles.length > 0) onAttachFiles?.(imageFiles)
    if (paths.length > 0) onAttachFilePaths?.(paths)
  }

  // 回调存 ref：页面每次渲染都会传新函数，监听器只挂一次，避免流式期间反复解绑重绑。
  const attachFilesRef = useRef(onAttachFiles)
  attachFilesRef.current = onAttachFiles
  const attachPathsRef = useRef(onAttachFilePaths)
  attachPathsRef.current = onAttachFilePaths
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled

  /**
   * 粘贴统一走窗口级监听：
   * - 焦点不在输入框时也能接住（拖拽可以在整块区域生效，粘贴也应该可以）；
   * - 资源管理器复制的文件优先按文件处理（Chromium 可能同时带上文件名字符串）；
   * - 带文字仍按文本粘贴（Office 等来源会同步带位图，编码会卡窗口）。
   */
  useEffect(() => {
    const readPastedPaths = (data: DataTransfer): string[] => {
      const paths = new Set<string>()
      for (const file of Array.from(data.files ?? [])) {
        let filePath = ''
        try {
          filePath = window.electronAPI.getPathForFile?.(file) ?? (file as File & { path?: string }).path ?? ''
        } catch {
          filePath = ''
        }
        if (filePath) paths.add(filePath)
      }
      if (paths.size === 0) {
        for (const filePath of window.electronAPI.readClipboardFilePaths?.() ?? []) {
          if (filePath) paths.add(filePath)
        }
      }
      return [...paths]
    }

    const listener = (event: ClipboardEvent) => {
      if (disabledRef.current) return
      const data = event.clipboardData
      if (!data) return
      if (attachPathsRef.current) {
        const paths = readPastedPaths(data)
        if (paths.length > 0) {
          event.preventDefault()
          attachPathsRef.current(paths)
          return
        }
      }
      if (data.getData('text/plain').trim()) return
      const images = imageFilesFromDataTransfer(data)
      if (images.length > 0 && attachFilesRef.current) {
        event.preventDefault()
        attachFilesRef.current(images)
      }
    }
    window.addEventListener('paste', listener)
    return () => window.removeEventListener('paste', listener)
  }, [])

  useEffect(() => {
    if (!autoFocus) return
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])

  // 编辑历史消息填入内容后聚焦到末尾：等这次渲染写入 value 再取长度。
  useEffect(() => {
    if (!focusRequestToken) return
    const frame = requestAnimationFrame(() => {
      const element = textareaRef.current
      if (!element) return
      element.focus()
      const end = element.value.length
      element.setSelectionRange(end, end)
    })
    return () => cancelAnimationFrame(frame)
  }, [focusRequestToken])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 52), 240)}px`
  }, [value])

  return (
    <div className="mx-auto w-full max-w-[840px]">
      <div
        className="relative rounded-[26px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] px-2.5 pb-2 pt-2 shadow-[0_18px_50px_-32px_rgba(0,0,0,0.5)]"
        onDragEnter={(event) => {
          console.log('[agent-drop] composer dragenter', {
            disabled,
            types: Array.from(event.dataTransfer?.types ?? []),
            marker: isProjectPathDragActive(),
          })
        }}
        onDragOver={(event) => {
          if (disabled) return
          const types = Array.from(event.dataTransfer?.types ?? [])
          if (!dragOverLoggedRef.current) {
            dragOverLoggedRef.current = true
            console.log('[agent-drop] composer dragover', { types, marker: isProjectPathDragActive() })
          }
          // 自定义 MIME 在部分环境 dragover 阶段读不到 types：一律放行 drop，交付时再按载荷分流。
          event.preventDefault()
          event.stopPropagation()
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
          setFileDragActive(types.includes('Files') || types.includes(PROJECT_PATH_DRAG_MIME) || isProjectPathDragActive())
        }}
        onDragLeave={(event) => {
          const next = event.relatedTarget as Node | null
          if (next && event.currentTarget.contains(next)) return
          dragOverLoggedRef.current = false
          setFileDragActive(false)
        }}
        onDrop={(event) => {
          dragOverLoggedRef.current = false
          handleFileDrop(event)
        }}
      >
        {fileDragActive ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[26px] border-2 border-dashed border-[color:var(--color-primary)]/45 bg-[color:var(--color-primary)]/5">
            <span className="rounded-full bg-[color:var(--color-popover)] px-3 py-1 text-[11px] font-medium text-[color:var(--color-foreground)] shadow-[var(--shadow-popover)]">{t('localAgent.dropFilesHint')}</span>
          </div>
        ) : null}
        {projectName || runMeta ? (
          <div className="flex flex-wrap items-center gap-1.5 px-1 pt-0.5 pb-1">
            {projectName ? (
              <span className="inline-flex h-6 max-w-[260px] items-center gap-1.5 rounded-full text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
                <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                <span className="truncate">{projectName}</span>
              </span>
            ) : null}
            {runMeta ? <span className="ml-auto shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{runMeta}</span> : null}
          </div>
        ) : null}

        {attachments.length > 0 || fileAttachments.length > 0 ? (
          <div className="flex flex-wrap items-start gap-2 px-1 pt-1">
            {attachments.map((attachment) => (
              <div key={attachment.id} className="group relative">
                <div className="h-14 w-14 overflow-hidden rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40">
                  <button type="button" className="block h-full w-full cursor-zoom-in" title={attachment.name} aria-label={attachment.name} onClick={() => attachment.dataUrl && setImagePreview({ src: attachment.dataUrl, name: attachment.name })}>
                    <img src={attachment.dataUrl} alt={attachment.name} className="h-full w-full object-cover" draggable={false} />
                  </button>
                </div>
                {onRemoveAttachment ? (
                  <button
                    type="button"
                    className="absolute -right-1.5 -top-1.5 z-10 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] text-[color:var(--color-muted-foreground)] opacity-0 shadow-[0_2px_6px_rgba(0,0,0,0.12)] transition-opacity hover:text-[color:var(--color-foreground)] group-hover:opacity-100"
                    onClick={() => onRemoveAttachment(attachment.id)}
                    title={t('localAgent.removeImage')}
                    aria-label={t('localAgent.removeImage')}
                  >
                    <X className="h-2.5 w-2.5" strokeWidth={2.4} />
                  </button>
                ) : null}
              </div>
            ))}
            {fileAttachments.map((attachment) => {
              const isDirectory = attachment.kind === 'directory'
              const canOpen = Boolean(onOpenAttachmentFile && attachment.relativePath)
              return (
                <div key={attachment.id} className={`group relative flex h-14 max-w-[240px] items-center gap-2 rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40 px-2.5 transition-colors ${canOpen ? 'hover:border-[color:var(--color-primary)]/45' : ''}`}>
                  <button
                    type="button"
                    aria-disabled={!canOpen}
                    onClick={() => {
                      if (canOpen) onOpenAttachmentFile?.(attachment)
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    aria-label={attachment.name}
                  >
                    {isDirectory ? <Folder className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} /> : <FileText className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
                    <Tooltip content={<span className="block break-all font-mono">{attachment.path}</span>} className="min-w-0 flex-1">
                      <span className="block min-w-0">
                        <span className="block truncate text-[11.5px] leading-4 text-[color:var(--color-foreground)]">
                          {attachment.name}
                          {isDirectory ? '/' : ''}
                        </span>
                        <span className={`block truncate text-[10px] leading-4 ${attachment.relativePath ? 'text-[color:var(--color-muted-foreground)]' : 'text-[color:var(--color-warning)]'}`}>{attachment.relativePath ?? t('localAgent.fileOutsideProject')}</span>
                      </span>
                    </Tooltip>
                  </button>
                  {onRemoveFile ? (
                    <button
                      type="button"
                      className="absolute -right-1.5 -top-1.5 z-10 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] text-[color:var(--color-muted-foreground)] opacity-0 shadow-[0_2px_6px_rgba(0,0,0,0.12)] transition-opacity hover:text-[color:var(--color-foreground)] group-hover:opacity-100"
                      onClick={() => onRemoveFile(attachment.id)}
                      title={t('localAgent.removeFile')}
                      aria-label={t('localAgent.removeFile')}
                    >
                      <X className="h-2.5 w-2.5" strokeWidth={2.4} />
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}

        {queuedMessages.length > 0 ? (
          <div className="mx-1 mb-1 overflow-hidden rounded-[14px] bg-[color:var(--color-accent)]/30">
            <div className="flex items-center justify-between px-2.5 pb-0.5 pt-1.5 text-[10px] text-[color:var(--color-muted-foreground)]">
              <span className="inline-flex items-center gap-1">
                <Clock3 className="h-3 w-3" strokeWidth={1.8} />
                {t('localAgent.sendQueue.title', { count: String(queuedMessages.length) })}
              </span>
              <span>{queueModeText ?? t(sendWhileRunning === 'interject' ? 'localAgent.sendQueue.modeInterject' : 'localAgent.sendQueue.modeQueue')}</span>
            </div>
            <div className="max-h-[150px] divide-y divide-[color:var(--color-border)]/40 overflow-y-auto px-1 pb-1" title={t('localAgent.sendQueue.dragHint')}>
              {queuedMessages.map((item) => {
                const editing = editingQueuedId === item.id
                const dragging = draggingQueuedId === item.id
                return (
                  <div
                    key={item.id}
                    draggable={!editing && !item.sending}
                    className={`group rounded-[10px] px-1.5 py-1.5 transition-colors ${dragging ? 'opacity-50' : 'hover:bg-[color:var(--color-card)]/60'} ${dragOverQueuedId === item.id && draggingQueuedId !== item.id ? 'bg-[color:var(--color-card)]/60 ring-1 ring-[color:var(--color-primary)]/40' : ''}`}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', item.id)
                      setDraggingQueuedId(item.id)
                    }}
                    onDragOver={(event) => {
                      if (!draggingQueuedId || draggingQueuedId === item.id) return
                      event.preventDefault()
                      setDragOverQueuedId(item.id)
                    }}
                    onDragLeave={() => {
                      setDragOverQueuedId((current) => (current === item.id ? null : current))
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      if (draggingQueuedId && draggingQueuedId !== item.id) onQueuedMove?.(draggingQueuedId, item.id)
                      setDraggingQueuedId(null)
                      setDragOverQueuedId(null)
                    }}
                    onDragEnd={() => {
                      setDraggingQueuedId(null)
                      setDragOverQueuedId(null)
                    }}
                  >
                    {editing ? (
                      <div className="flex items-start gap-1.5">
                        <GripVertical className="invisible mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.8} />
                        <div className="flex min-w-0 flex-1 items-stretch overflow-hidden rounded-[8px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]">
                          <Textarea
                            ref={queuedEditRef}
                            autoFocus
                            value={editingQueuedText}
                            onChange={(event) => setEditingQueuedText(event.target.value)}
                            rows={2}
                            textSize="sm"
                            className="min-h-[48px] min-w-0 flex-1 resize-none rounded-none border-0 p-2.5 text-[11.5px] shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                                event.preventDefault()
                                saveQueuedEdit(item)
                              } else if (event.key === 'Escape') {
                                setEditingQueuedId(null)
                              }
                            }}
                          />
                          <div className="flex w-14 shrink-0 flex-col border-l border-[color:var(--color-border)]">
                            <button type="button" className="flex-1 rounded-none bg-[color:var(--color-primary)] text-[11px] font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)]" onClick={() => saveQueuedEdit(item)}>
                              {t('localAgent.sendQueue.save')}
                            </button>
                            <button type="button" className="flex-1 rounded-none border-t border-[color:var(--color-border)] text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={() => setEditingQueuedId(null)}>
                              {t('localAgent.sendQueue.cancel')}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start gap-1.5">
                        <GripVertical className="mt-0.5 h-3 w-3 shrink-0 cursor-grab text-[color:var(--color-muted-foreground)]/50 opacity-60 transition-opacity group-hover:opacity-90" strokeWidth={1.8} />
                        <div className="min-w-0 flex-1">
                          <div className="line-clamp-2 text-[11.5px] leading-4 text-[color:var(--color-foreground)]">{item.prompt || t(item.attachments?.length ? 'localAgent.sendQueue.imageOnly' : 'localAgent.sendQueue.filesOnly')}</div>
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
                                  {file.kind === 'directory' ? <Folder className="h-3 w-3 shrink-0" strokeWidth={1.7} /> : <FileText className="h-3 w-3 shrink-0" strokeWidth={1.7} />}
                                  <span className="truncate">
                                    {file.name}
                                    {file.kind === 'directory' ? '/' : ''}
                                  </span>
                                </span>
                              ))}
                            </div>
                          ) : null}
                          {item.error ? <div className="mt-0.5 text-[10px] leading-4 text-[color:var(--color-destructive)]">{t('localAgent.sendQueue.failed', { error: item.error })}</div> : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {item.sending ? (
                            <span className="inline-flex items-center gap-1 px-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">
                              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
                              {t('localAgent.sendQueue.sending')}
                            </span>
                          ) : null}
                          {!item.sending && onQueuedEdit ? (
                            <button
                              type="button"
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                              title={t('localAgent.sendQueue.edit')}
                              aria-label={t('localAgent.sendQueue.edit')}
                              onClick={() => {
                                setEditingQueuedId(item.id)
                                setEditingQueuedText(item.prompt)
                              }}
                            >
                              <Pencil className="h-3 w-3" strokeWidth={1.9} />
                            </button>
                          ) : null}
                          {item.error ? (
                            <button type="button" className="rounded-full px-1 text-[10.5px] font-medium text-[color:var(--color-primary)] hover:bg-[color:var(--color-accent)]" onClick={() => onQueuedRetry?.(item.id)}>
                              {t('localAgent.sendQueue.retry')}
                            </button>
                          ) : !item.sending && onQueuedSendNow ? (
                            <button
                              type="button"
                              className="rounded-full px-1 text-[10.5px] font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-40"
                              disabled={!active || Boolean(item.attachments?.length) || Boolean(item.files?.length) || anyQueuedSending}
                              title={!active ? t('localAgent.sendQueue.autoHint') : item.attachments?.length || item.files?.length ? t('localAgent.sendQueue.attachmentsHint') : t('localAgent.sendQueue.sendNowHint')}
                              onClick={() => onQueuedSendNow(item.id)}
                            >
                              {t('localAgent.sendQueue.sendNow')}
                            </button>
                          ) : null}
                          {!item.sending ? (
                            <button
                              type="button"
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                              title={t('localAgent.sendQueue.remove')}
                              aria-label={t('localAgent.sendQueue.remove')}
                              onClick={() => onQueuedRemove?.(item.id)}
                            >
                              <X className="h-3 w-3" strokeWidth={2} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}

        <Textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholderOverride ?? t(active ? (sendWhileRunning === 'interject' ? 'localAgent.interjectPlaceholder' : 'localAgent.sendQueue.placeholder') : 'localAgent.inputPlaceholder')}
          textSize="sm"
          rows={2}
          disabled={disabled}
          className="resize-none rounded-none border-0 px-1 py-1.5 focus-visible:ring-0 focus-visible:ring-offset-0 disabled:opacity-60"
          style={{ background: 'transparent', border: 'none', boxShadow: 'none', minHeight: '52px' }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (canSend) onSend()
            }
          }}
        />

        {error ? (
          <div className="mx-1 mt-1 flex items-start gap-1.5 rounded-[10px] bg-[color:var(--color-destructive)]/10 px-2 py-1.5 text-[11px] leading-4 text-[color:var(--color-destructive)]">
            <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
            <span className="line-clamp-3 min-w-0 break-words" title={error}>
              {error}
            </span>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 px-1 pb-0.5 pt-1.5">
          <div className="flex min-w-0 items-center gap-2">
            {demoMode ? null : (
              <button
                type="button"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                onClick={onOpenCapabilities}
                title={t('localAgent.capabilities')}
                aria-label={t('localAgent.capabilities')}
              >
                <Plus className="h-4 w-4" strokeWidth={1.8} />
              </button>
            )}
            {approvalPolicy && onApprovalPolicyChange ? <AgentApprovalMode policy={approvalPolicy} onChange={onApprovalPolicyChange} /> : null}
            {disabledHint ? <span className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">{disabledHint}</span> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {contextTokens !== null && contextBudget ? <ContextMeter used={contextTokens} total={contextBudget} breakdown={contextBreakdown} sent={sentMessages} sentOf={totalMessages} onCompress={onCompressContext} compressing={compressingContext} canCompress={canCompressContext} /> : null}
            {demoMode ? null : modelOptions.length > 0 ? (
              <Select ariaLabel={t('localAgent.model')} value={modelId} options={modelOptions} onChange={onModelChange} textSize="xs" matchTriggerWidth={false} minDropdownWidth={220} triggerClassName="h-7 px-2.5 text-[11px]" />
            ) : (
              <button type="button" className="text-[11px] text-[color:var(--color-warning)] hover:underline" onClick={onManageModels}>
                {t('localAgent.noModel')}
              </button>
            )}
            {active && !canSend ? (
              <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[color:var(--color-accent)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/80" onClick={onStop} title={t('localAgent.stop')} aria-label={t('localAgent.stop')}>
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-primary-hover disabled:bg-[color:var(--color-accent)] disabled:text-[color:var(--color-muted-foreground)]"
                onClick={onSend}
                disabled={!canSend}
                title={active ? queueActionLabel : t('localAgent.send')}
                aria-label={active ? queueActionLabel : t('localAgent.send')}
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2} />
              </button>
            )}
          </div>
        </div>
      </div>
      <AgentImageLightbox preview={imagePreview} onClose={() => setImagePreview(null)} />
    </div>
  )
}
