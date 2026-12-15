import { ArrowUp, Check, Copy, Folder, FolderOpen, Globe, Loader2, Lock, LockOpen, Plus, Square, X } from 'lucide-react'
import { type DragEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LocalAgentCommandPolicy, LocalAgentContextBreakdown, LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentSendWhileRunning } from '../../../shared/localAgent/types'
import { FileIcon } from '../../components/FileIcon'
import { Select, type SelectOption } from '../../components/ui/select'
import { Textarea } from '../../components/ui/textarea'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { browserTabToContextNote } from '../../lib/browserAnnotationContext'
import { BROWSER_TAB_DRAG_MIME, endBrowserTabDrag, isBrowserTabDragActive, readBrowserTabDrag } from '../../lib/browserTabDrag'
import { TEXT_INPUT_ATTACHMENT_ACCEPT_ATTR, TEXT_INPUT_PASTE_ATTACHMENT_EVENT, type TextInputPasteAttachmentDetail } from '../../lib/textInputContextMenu'
import { isProjectPathDragActive, PROJECT_PATH_DRAG_MIME, readProjectPathsFromDataTransfer } from '../code/code.treeDrag'
import { AgentApprovalMode, type AgentApprovalPreset } from './AgentApprovalMode'
import { AgentContextNoteChip } from './AgentContextNoteChip'
import { AgentImageLightbox, type AgentImagePreviewState } from './AgentImageLightbox'
import { imageFilesFromDataTransfer } from './agentImage'
import { AgentQueuedIndicator } from '../../../../../packages/agent-ui/src/AgentQueuedIndicator'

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
  /** 浏览器标签 / 网页标注等上下文备注：随消息发给 Agent，只进模型提示不写落盘正文。 */
  contextNotes?: LocalAgentContextNote[]
  onRemoveContextNote?: (id: string) => void
  /** 拖入浏览器标签（或从右栏「发给 Agent」进来）时新增一条上下文备注。 */
  onAttachContextNote?: (note: LocalAgentContextNote) => void
  /** 点击可跳转的上下文 chip（浏览器标签）：把对应页面切回浏览器面板。 */
  onOpenContextNote?: (note: LocalAgentContextNote) => void
  /** 项目名同一行的右侧运行摘要（步数 / 改动数等）。 */
  runMeta?: string | null
  /** 本会话排队中的条数：主进程队列 + 本窗口待发送，>0 时在卡片头上挂一枚排队图标。 */
  queuedCount?: number
  /** 当前会话已花费（估算金额，多币种已拼接好）；空串 = 模型没配单价，不显示。 */
  spendLabel?: string | null
  /** 对话是否吸附在底部（undefined = 当前没有对话，不显示吸底锁）。 */
  pinnedToBottom?: boolean
  /** 点吸底锁：在「吸附」与「解除吸附」之间切换。 */
  onTogglePinnedToBottom?: () => void
  /** 当前会话的落盘目录：顶部右侧只提供复制，不展示路径本身。 */
  storagePath?: string | null
  /** 递增 token：外部把内容填入输入框后请求聚焦光标到末尾（如编辑历史消息）。 */
  focusRequestToken?: number
  /** 点击已附加的文件/文件夹：由页面决定打开右 rail 预览或定位。 */
  onOpenAttachmentFile?: (file: LocalAgentFileAttachment) => void
  onRemoveFile?: (id: string) => void
  /** 运行中发送：默认排队，等当前 run 结束后自动发送。 */
  sendWhileRunning?: LocalAgentSendWhileRunning
  modelId: string
  modelOptions: SelectOption[]
  onModelChange: (modelId: string) => void
  onManageModels: () => void
  /** 合并的本机模型 / ACP Agent 目标选择；传入时替代模型下拉。 */
  targetOptions?: SelectOption[]
  targetValue?: string
  onTargetChange?: (value: string) => void
  /** 目标可选（本机需选到模型，ACP Agent 直接可用）。 */
  targetReady?: boolean
  /** 外部 Agent 的会话控制（模式/配置）：渲染在本机审批模式的位置。 */
  sessionControls?: ReactNode
  /** 外部 Agent 的模型选择：渲染在目标选择器旁。 */
  targetModelControl?: ReactNode
  onOpenCapabilities: () => void
  /** 目标不是本机 Agent 时没有本机能力面板，隐藏「+」入口。 */
  capabilitiesAvailable?: boolean
  active: boolean
  busy: boolean
  autoFocus?: boolean
  disabled?: boolean
  disabledHint?: string
  /** 最近一次模型调用的上下文占用（tokens）；无数据时不显示用量。 */
  contextTokens?: number | null
  /** 本次真正生效的上下文上限（tokens）；由 resolveLocalAgentContextBudget 从名义窗口派生，与主进程裁剪同源。 */
  contextBudget?: number
  /** 名义上下文窗口（tokens）；计量条分母显示它，避免用户看到派生后的可用预算而误以为设置没生效。 */
  contextWindow?: number
  /** 自动压缩阈值（可用预算的百分比）；卡片里描述触发点，未开启压缩时不传。 */
  contextCompressThresholdPercent?: number
  /** 最近一次请求实际送出的消息条数 / 消息总条数；被裁剪时不相等。 */
  sentMessages?: number
  totalMessages?: number
  /** 最近一次模型调用的上下文构成；无数据时只显示简单用量。 */
  contextBreakdown?: LocalAgentContextBreakdown | null
  /** 本轮还没回报用量：计量条里展示的是上一次的结果，降透明度，卡片顶部提示正在计算中。 */
  contextCalculating?: boolean
  /** 手动压缩入口（上下文卡片的按钮）。 */
  onCompressContext?: () => void
  compressingContext?: boolean
  canCompressContext?: boolean
  /** 命令审批模式（输入框内的三档预设）；对下一条消息生效。 */
  approvalPolicy?: LocalAgentCommandPolicy
  onApprovalPolicyChange?: (policy: AgentApprovalPreset) => void
  /** 浏览器总开关开启时，显示「打开浏览器」入口（用户有头打开，Agent 会接管）。 */
  browserEnabled?: boolean
  /** 正在等待 Agent 当前动作结束后打开/迁移浏览器。 */
  browserOpening?: boolean
  onOpenBrowser?: () => void
  /** 当前会话有浏览器标签页：在「打开浏览器」旁提供关闭入口。 */
  browserClosable?: boolean
  /** 正在关闭浏览器：按钮转圈并禁用，直到主进程真的关完。 */
  browserClosing?: boolean
  onCloseBrowser?: () => void
  /** 演示模式：不绑定真实模型，隐藏模型选择，发送只进入队列。 */
  demoMode?: boolean
  /** 输入框占位文案覆盖（演示场景用）。 */
  placeholderOverride?: string
}

function formatTokenCount(value: number): string {
  if (value < 1000) return String(value)
  if (value >= 1_000_000) {
    const m = value / 1_000_000
    return `${m >= 100 ? Math.round(m) : Math.round(m * 10) / 10}M`
  }
  const k = value / 1000
  return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`
}

const CONTEXT_SEGMENTS = [
  { key: 'systemPrompt', tone: 'bg-[color:var(--color-muted-foreground)]/25' },
  { key: 'tools', tone: 'bg-[color:var(--color-muted-foreground)]/50' },
  { key: 'messages', tone: 'bg-[color:var(--color-foreground)]/60' },
  { key: 'currentInput', tone: 'bg-[color:var(--color-foreground)]/30' },
  { key: 'other', tone: 'bg-[color:var(--color-muted-foreground)]/20' },
] as const satisfies ReadonlyArray<{ key: Exclude<keyof LocalAgentContextBreakdown, 'inputTokens'>; tone: string }>

const CONTEXT_CARD_WIDTH = 264

type ContextCardAnchor = { bottom: number; right?: number; left?: number }

function formatContextPercent(value: number, total: number): string {
  if (total <= 0 || value <= 0) return '0%'
  const percent = (value / total) * 100
  if (percent < 0.1) return '<0.1%'
  if (percent < 10) return `${Math.round(percent * 10) / 10}%`
  return `${Math.round(percent)}%`
}

type ContextCompressProps = {
  onCompress?: () => void
  compressing?: boolean
  canCompress?: boolean
}

function ContextBreakdownCard({
  used,
  breakdown,
  windowTokens,
  budget,
  percent,
  thresholdPercent,
  anchor,
  sent,
  sentOf,
  calculating = false,
  onCompress,
  compressing = false,
  canCompress = false,
}: { used: number; breakdown: LocalAgentContextBreakdown | null; windowTokens: number; budget: number; percent: number; thresholdPercent?: number; anchor: ContextCardAnchor; sent?: number; sentOf?: number; calculating?: boolean } & ContextCompressProps) {
  const { t } = useI18n()
  const reservedPercent = Math.max(0, 100 - Math.round((budget / Math.max(windowTokens, 1)) * 100))
  const compressTrigger = thresholdPercent !== undefined ? Math.round((budget * thresholdPercent) / 100) : undefined
  return (
    <div
      data-agent-context-card=""
      role="dialog"
      aria-label={t('localAgent.context.title')}
      className="fixed z-[10010] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-3.5 text-left shadow-[var(--shadow-popover)] backdrop-blur-[14px]"
      style={{ width: CONTEXT_CARD_WIDTH, ...anchor }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.context.title')}</span>
        <span className="text-[11px] font-medium tabular-nums text-[color:var(--color-foreground)]">{percent}%</span>
      </div>
      <div className="mt-1 text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.context.usedSummary', { used: formatTokenCount(used), total: formatTokenCount(windowTokens) })}</div>
      {calculating ? (
        <div className="mt-2 inline-flex items-center gap-1.5 rounded-[8px] bg-[color:var(--color-accent)]/60 px-2 py-1 text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={1.8} />
          <span>{t('localAgent.context.calculating')}</span>
        </div>
      ) : null}
      {breakdown ? (
        <>
          <div className="mt-3 flex h-2 gap-px overflow-hidden rounded-full bg-[color:var(--color-accent)]">
            {CONTEXT_SEGMENTS.map((segment) => {
              const tokens = breakdown[segment.key]
              if (tokens <= 0) return null
              // 条代表整个窗口上限，分段按占窗口比例落位；占比太小画不出像素的直接略过。
              const share = (tokens / Math.max(windowTokens, 1)) * 100
              if (share < 0.5) return null
              return <span key={segment.key} className={segment.tone} style={{ width: `${share}%`, minWidth: 2 }} />
            })}
          </div>
          <div className="mt-3 flex flex-col gap-2">
            {CONTEXT_SEGMENTS.map((segment) => (
              <div key={segment.key} className="flex items-center justify-between gap-2 text-[11px] leading-4">
                <span className="inline-flex items-center gap-2 text-[color:var(--color-foreground)]">
                  <span className={`h-2 w-2 shrink-0 rounded-[3px] ${segment.tone}`} />
                  {t(`localAgent.context.${segment.key}`)}
                </span>
                <span className="tabular-nums text-[color:var(--color-muted-foreground)]">{formatContextPercent(breakdown[segment.key], windowTokens)}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}
      <div className="mt-3 rounded-[10px] bg-[color:var(--color-accent)]/60 px-2.5 py-2">
        <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
          <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.context.windowLabel')}</span>
          <span className="tabular-nums text-[color:var(--color-foreground)]">{formatTokenCount(windowTokens)}</span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] leading-4">
          <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.context.budgetLabel')}</span>
          <span className="tabular-nums text-[color:var(--color-foreground)]">{formatTokenCount(budget)}</span>
        </div>
        {compressTrigger !== undefined && thresholdPercent !== undefined ? (
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] leading-4">
            <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.context.compressLabel')}</span>
            <span className="tabular-nums text-[color:var(--color-foreground)]">
              {formatTokenCount(compressTrigger)} · {thresholdPercent}%
            </span>
          </div>
        ) : null}
        <div className="mt-1.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.context.budgetHint', { reserve: String(reservedPercent) })}</div>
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

function ContextMeter({
  used,
  windowTokens,
  budget,
  thresholdPercent,
  breakdown,
  sent,
  sentOf,
  calculating = false,
  onCompress,
  compressing,
  canCompress,
}: { used: number; windowTokens: number; budget: number; thresholdPercent?: number; breakdown?: LocalAgentContextBreakdown | null; sent?: number; sentOf?: number; calculating?: boolean } & ContextCompressProps) {
  const { t } = useI18n()
  // 外层展示「已用 / 设置窗口」；颜色阈值仍按真正生效的可用预算判定，贴边时才变色。
  const percent = Math.min(100, Math.max(0, Math.round((used / Math.max(windowTokens, 1)) * 100)))
  const pressure = Math.min(100, Math.max(0, Math.round((used / Math.max(budget, 1)) * 100)))
  const tone = pressure >= 95 ? 'var(--color-destructive)' : pressure >= 80 ? 'var(--color-warning)' : 'var(--color-muted-foreground)'
  const hasBreakdown = Boolean(breakdown && breakdown.inputTokens > 0)
  // 正在计算中也允许展开：数字是旧的，但用户仍能看到上一次的分区明细。
  const canOpen = hasBreakdown || calculating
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
        className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-1.5 transition-colors hover:bg-[color:var(--color-accent)]/60 ${calculating ? 'opacity-60' : ''}`}
        aria-label={t('localAgent.context.title')}
        aria-expanded={canOpen ? open : undefined}
        title={canOpen ? undefined : t('localAgent.contextUsage', { used: formatTokenCount(used), total: formatTokenCount(windowTokens), percent: String(percent) })}
        onClick={() => canOpen && setOpen((current) => !current)}
      >
        <span className="h-1.5 w-12 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
          <span className="block h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(percent, 8)}%`, background: tone }} />
        </span>
        <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">
          {formatTokenCount(used)}/{formatTokenCount(windowTokens)}
          <span className="ml-1 opacity-70">· {formatContextPercent(used, windowTokens)}</span>
        </span>
      </button>
      {open && canOpen && anchor
        ? createPortal(
            <ContextBreakdownCard
              used={used}
              breakdown={breakdown ?? null}
              windowTokens={windowTokens}
              budget={budget}
              percent={percent}
              thresholdPercent={thresholdPercent}
              anchor={anchor}
              sent={sent}
              sentOf={sentOf}
              calculating={calculating}
              onCompress={onCompress}
              compressing={compressing}
              canCompress={canCompress}
            />,
            document.body,
          )
        : null}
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
  contextNotes = [],
  onRemoveContextNote,
  onAttachContextNote,
  onOpenContextNote,
  runMeta,
  queuedCount = 0,
  spendLabel,
  pinnedToBottom,
  onTogglePinnedToBottom,
  storagePath = null,
  focusRequestToken = 0,
  onOpenAttachmentFile,
  onRemoveFile,
  modelId,
  modelOptions,
  onModelChange,
  onManageModels,
  targetOptions,
  targetValue = '',
  onTargetChange,
  targetReady = false,
  sessionControls,
  targetModelControl,
  onOpenCapabilities,
  capabilitiesAvailable = true,
  browserEnabled = false,
  browserOpening = false,
  onOpenBrowser,
  browserClosable = false,
  browserClosing = false,
  onCloseBrowser,
  sendWhileRunning = 'queue',
  active,
  busy,
  autoFocus = false,
  disabled = false,
  disabledHint,
  contextTokens = null,
  contextBudget,
  contextWindow,
  contextCompressThresholdPercent,
  sentMessages,
  totalMessages,
  contextBreakdown = null,
  contextCalculating = false,
  onCompressContext,
  compressingContext = false,
  canCompressContext = false,
  approvalPolicy,
  onApprovalPolicyChange,
  demoMode = false,
  placeholderOverride,
}: AgentComposerProps) {
  const { t } = useI18n()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [fileDragActive, setFileDragActive] = useState(false)
  const [tabDragActive, setTabDragActive] = useState(false)
  const [storageCopied, setStorageCopied] = useState(false)
  useEffect(() => {
    if (!storageCopied) return
    const timer = window.setTimeout(() => setStorageCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [storageCopied])
  const copyStoragePath = () => {
    if (!storagePath) return
    void navigator.clipboard
      .writeText(storagePath)
      .then(() => setStorageCopied(true))
      .catch(() => undefined)
  }
  const openStorageFolder = (event: { preventDefault: () => void }) => {
    event.preventDefault()
    if (!storagePath) return
    void window.electronAPI.openFolder(storagePath)
  }
  const dragOverLoggedRef = useRef(false)
  const [imagePreview, setImagePreview] = useState<AgentImagePreviewState | null>(null)
  const hasTargetOptions = (targetOptions?.length ?? 0) > 0
  const canSend = Boolean(value.trim() || attachments.length || fileAttachments.length || contextNotes.length) && !busy && !disabled && (demoMode || (hasTargetOptions ? targetReady : Boolean(modelId) && modelOptions.length > 0))
  const queueActionLabel = active && sendWhileRunning === 'interject' && attachments.length === 0 && fileAttachments.length === 0 && contextNotes.length === 0 ? t('localAgent.sendQueue.interject') : t('localAgent.sendQueue.send')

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
    const browserTab = readBrowserTabDrag(data)
    if (browserTab) {
      event.preventDefault()
      event.stopPropagation()
      setFileDragActive(false)
      setTabDragActive(false)
      endBrowserTabDrag()
      onAttachContextNote?.(browserTabToContextNote({ id: browserTab.tabId, url: browserTab.url, title: browserTab.title }))
      requestAnimationFrame(() => textareaRef.current?.focus())
      return
    }
    const encodedProjectPaths = data.getData(PROJECT_PATH_DRAG_MIME)
    if (encodedProjectPaths) {
      event.preventDefault()
      event.stopPropagation()
      setFileDragActive(false)
      const projectPaths = readProjectPathsFromDataTransfer(data)
      if (projectPaths.length > 0) {
        if (!onAttachProjectPaths) console.warn('[agent-drop] onAttachProjectPaths is not wired for this composer')
        onAttachProjectPaths?.(projectPaths)
        // 拖入后聚焦输入框，接着写文字。
        requestAnimationFrame(() => textareaRef.current?.focus())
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
    if (imageFiles.length > 0 || paths.length > 0) requestAnimationFrame(() => textareaRef.current?.focus())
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

  /**
   * 右键卡片的「粘贴」只带剪贴板快照，不带 clipboardData，因此单独接一条事件：
   * 图片/文件仍走上面的附件管道，与 Ctrl+V 完全一致。
   */
  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<TextInputPasteAttachmentDetail>).detail
      if (!detail) return
      event.preventDefault()
      if (detail.images.length > 0) attachFilesRef.current?.(detail.images)
      if (detail.filePaths.length > 0) attachPathsRef.current?.(detail.filePaths)
      requestAnimationFrame(() => textareaRef.current?.focus())
    }
    element.addEventListener(TEXT_INPUT_PASTE_ATTACHMENT_EVENT, listener)
    return () => element.removeEventListener(TEXT_INPUT_PASTE_ATTACHMENT_EVENT, listener)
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
          const tabDrag = types.includes(BROWSER_TAB_DRAG_MIME) || isBrowserTabDragActive()
          setTabDragActive(tabDrag)
          setFileDragActive(tabDrag || types.includes('Files') || types.includes(PROJECT_PATH_DRAG_MIME) || isProjectPathDragActive())
        }}
        onDragLeave={(event) => {
          const next = event.relatedTarget as Node | null
          if (next && event.currentTarget.contains(next)) return
          dragOverLoggedRef.current = false
          setFileDragActive(false)
          setTabDragActive(false)
        }}
        onDrop={(event) => {
          dragOverLoggedRef.current = false
          handleFileDrop(event)
        }}
      >
        {fileDragActive ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[26px] border-2 border-dashed border-[color:var(--color-primary)]/45 bg-[color:var(--color-primary)]/5">
            <span className="rounded-full bg-[color:var(--color-popover)] px-3 py-1 text-[11px] font-medium text-[color:var(--color-foreground)] shadow-[var(--shadow-popover)]">{tabDragActive ? t('localAgent.dropBrowserTabHint') : t('localAgent.dropFilesHint')}</span>
          </div>
        ) : null}
        {projectName || runMeta || spendLabel || storagePath || queuedCount > 0 || typeof pinnedToBottom === 'boolean' ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-1 pt-0.5 pb-1">
            {projectName ? (
              <span className="inline-flex h-6 max-w-[260px] items-center gap-1.5 rounded-full text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
                <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                <span className="truncate">{projectName}</span>
              </span>
            ) : null}
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {typeof pinnedToBottom === 'boolean' ? (
                <Tooltip delayMs={140} interactive={false} content={t(pinnedToBottom ? 'localAgent.pinnedToBottomHint' : 'localAgent.pinnedToBottomOffHint')}>
                  <button
                    type="button"
                    onClick={onTogglePinnedToBottom}
                    aria-pressed={pinnedToBottom}
                    aria-label={t(pinnedToBottom ? 'localAgent.pinnedToBottom' : 'localAgent.pinnedToBottomOff')}
                    className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors ${
                      pinnedToBottom ? 'border-[color:var(--color-primary)]/30 bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'
                    }`}
                  >
                    {pinnedToBottom ? <Lock className="h-3 w-3 shrink-0" strokeWidth={2} /> : <LockOpen className="h-3 w-3 shrink-0" strokeWidth={2} />}
                    {t(pinnedToBottom ? 'localAgent.pinnedToBottom' : 'localAgent.pinnedToBottomOff')}
                  </button>
                </Tooltip>
              ) : null}
              {runMeta ? <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{runMeta}</span> : null}
              {/* 运行中的大卡片：本会话还有几条排着队，一眼可见（主进程队列 + 本窗口待发送）。 */}
              {queuedCount > 0 ? (
                <Tooltip delayMs={140} interactive={false} content={t('localAgent.queue.threadBadge', { count: String(queuedCount) })}>
                  <span className="inline-flex h-6 shrink-0 items-center rounded-full border border-[color:var(--color-border)] px-2 text-[color:var(--color-muted-foreground)]">
                    <AgentQueuedIndicator count={queuedCount} size={12} showCount />
                  </span>
                </Tooltip>
              ) : null}
              {spendLabel ? (
                <Tooltip delayMs={140} interactive={false} content={t('localAgent.spend.sessionHint')}>
                  <span className="inline-flex h-6 items-center rounded-full border border-[color:var(--color-border)] px-2 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.spend.session', { amount: spendLabel })}</span>
                </Tooltip>
              ) : null}
              {storagePath ? (
                <Tooltip delayMs={120} interactive={false} content={t(storageCopied ? 'localAgent.storage.copied' : 'localAgent.storage.copyHint')}>
                  <button
                    type="button"
                    onClick={copyStoragePath}
                    onContextMenu={openStorageFolder}
                    aria-label={t('localAgent.storage.copy')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  >
                    {storageCopied ? <Check className="h-3.5 w-3.5 text-[color:var(--color-success)]" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />}
                  </button>
                </Tooltip>
              ) : null}
            </div>
          </div>
        ) : null}

        {attachments.length > 0 || fileAttachments.length > 0 || contextNotes.length > 0 ? (
          <div className="flex flex-wrap items-start gap-2 px-1 pt-1">
            {contextNotes.map((note) => (
              // 浏览器标签 chip 可点：直接把它对应的页面切回浏览器面板。
              <AgentContextNoteChip key={note.id} note={note} onOpen={onOpenContextNote} onRemove={onRemoveContextNote} />
            ))}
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
                    {isDirectory ? <Folder className="h-[18px] w-[18px] shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} /> : <FileIcon path={attachment.relativePath ?? attachment.name} className="h-[18px] w-[18px] shrink-0" />}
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

        <Textarea
          ref={textareaRef}
          {...{ [TEXT_INPUT_ATTACHMENT_ACCEPT_ATTR]: 'local-agent-composer' }}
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

        <div className="flex items-center justify-between gap-2 px-1 pb-0.5 pt-1.5">
          <div className="flex min-w-0 items-center gap-2">
            {demoMode || !capabilitiesAvailable ? null : (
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
            {sessionControls}
            {browserEnabled && onOpenBrowser && !demoMode ? (
              <Tooltip content={t(browserOpening ? 'localAgent.browser.pill.opening' : 'localAgent.browser.pill.open')}>
                <button
                  type="button"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-default disabled:hover:bg-transparent"
                  onClick={onOpenBrowser}
                  disabled={browserOpening}
                  aria-label={t(browserOpening ? 'localAgent.browser.pill.opening' : 'localAgent.browser.pill.open')}
                >
                  {browserOpening ? <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.8} /> : <Globe className="h-4 w-4" strokeWidth={1.8} />}
                </button>
              </Tooltip>
            ) : null}
            {browserClosable && onCloseBrowser && !demoMode ? (
              <Tooltip content={t(browserClosing ? 'localAgent.browser.pill.closing' : 'localAgent.browser.pill.close')}>
                <button
                  type="button"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive)]/10 hover:text-[color:var(--color-destructive)] disabled:cursor-default disabled:hover:bg-transparent"
                  onClick={onCloseBrowser}
                  disabled={browserClosing}
                  aria-label={t(browserClosing ? 'localAgent.browser.pill.closing' : 'localAgent.browser.pill.close')}
                >
                  {browserClosing ? <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.8} /> : <X className="h-4 w-4" strokeWidth={1.8} />}
                </button>
              </Tooltip>
            ) : null}
            {disabledHint ? <span className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">{disabledHint}</span> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {contextTokens !== null && contextBudget ? (
              <ContextMeter
                used={contextTokens}
                windowTokens={contextWindow && contextWindow > 0 ? contextWindow : contextBudget}
                budget={contextBudget}
                thresholdPercent={contextCompressThresholdPercent}
                breakdown={contextBreakdown}
                calculating={contextCalculating}
                sent={sentMessages}
                sentOf={totalMessages}
                onCompress={onCompressContext}
                compressing={compressingContext}
                canCompress={canCompressContext}
              />
            ) : null}
            {targetModelControl}
            {demoMode ? null : hasTargetOptions ? (
              <Select ariaLabel={t('localAgent.agentTarget')} value={targetValue} options={targetOptions ?? []} onChange={(next) => onTargetChange?.(next)} textSize="xs" matchTriggerWidth={false} minDropdownWidth={240} triggerClassName="h-7 px-2.5 text-[11px]" />
            ) : modelOptions.length > 0 ? (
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
