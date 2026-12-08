import { AlertCircle, ArrowDown, BotMessageSquare, Check, ChevronDown, Copy, Folder, Loader2, Pencil, RefreshCw } from 'lucide-react'
import { isValidElement, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isTerminalLocalAgentStatus, parseLocalAgentRunInterruption } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentMessage, LocalAgentRunDetail, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { FileIcon } from '../../components/FileIcon'
import { Collapse } from '../../components/ui/collapse'
import { Tooltip } from '../../components/ui/tooltip'
import { useVirtualRows, VirtualRows } from '../../components/VirtualRows'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { parseProjectFileRefHref } from '../../lib/markdownProjectFileLink'
import { useAppStore } from '../../stores/appStore'
import type { LocalAgentRetryState } from '../../stores/appStore.types'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { AgentContextNoteChip } from './AgentContextNoteChip'
import { AgentImageLightbox } from './AgentImageLightbox'
import { AgentStatusIndicator } from './AgentStatusIndicator'
import { AgentTurnChangesCard } from './AgentTurnChangesCard'
import { AgentTurnSegment, type AgentTurnSegmentMeta } from './AgentTurnSegment'
import { type AgentTurnFailure, AgentTurnTimeline, type AgentTurnTimelineItem } from './AgentTurnTimeline'
import { type AgentTurnChangedFile, aggregateTurnChangedFiles } from './agent.turnChanges'
import { formatAgentMessageTime, formatAgentTurnDuration, isLocalAgentRunActive, isLocalAgentTurnStart } from './agent.ui'

/** 输入框 header 的吸底锁要反向控制对话：页面持有这个控制器，对话挂载后写入。 */
export type AgentConversationFollowController = {
  /** true = 立刻贴底并继续跟随；false = 停止跟随，保留当前阅读位置。 */
  setPinnedToBottom: (pinned: boolean) => void
}

type AgentConversationProps = {
  detail: LocalAgentRunDetail | null
  projectPath: string
  /** 审批卡已移到输入框上方：这里只用来暂停流式光标/等待点，避免双反馈。 */
  approvalPending?: boolean
  /** 发送后、真实消息落盘前：AI 侧立即显示等待动画，制造“马上响应”的反馈。 */
  pendingReply?: boolean
  /** 乐观回显的消息 id：气泡带入场上浮动画。 */
  pendingMessageId?: string | null
  /** 轮次时间线（右侧刻度 + 悬停预览卡）；不传则不显示。 */
  timeline?: AgentTurnTimelineItem[]
  /** 是否吸附在对话底部：翻转时通知页面，输入框 header 据此显示吸底锁。 */
  onPinnedToBottomChange?: (pinned: boolean) => void
  /** 吸底锁的反向控制入口：页面传 ref，对话挂载后写入控制器（点锁即解锁/重新吸附）。 */
  followControllerRef?: { current: AgentConversationFollowController | null }
  /** 正文引用/时间线改动文件：打开右栏预览；引用带行号时一并定位。 */
  onOpenFile?: (relativePath: string, line?: number | null) => void
  /** 对话末尾的改动大卡片：打开右栏概览（审阅分区集中列出本轮改动）。 */
  onOpenChangesOverview?: () => void
  /** 右栏概览当前就是展开状态：卡片的点击语义变为收起。 */
  changesOverviewOpen?: boolean
  /** 右 rail 折叠时，时间线让开 72px 折叠轨，停在展开按钮左侧。 */
  railCollapsed?: boolean
  /** 用户消息「编辑」：把内容填入输入框（不自动发送）。 */
  onEditUserMessage?: (content: string) => void
  /** 点用户消息里的文件附件：在工作区右栏打开（文件预览 / 文件夹定位）。 */
  onOpenAttachmentFile?: (file: LocalAgentFileAttachment) => void
  /** 点用户消息里的浏览器标签引用：把对应页面切回右栏浏览器（已关的标签按地址重开）。 */
  onOpenContextNote?: (note: LocalAgentContextNote) => void
}

/** 已落盘图片按需读回 data URL 展示；乐观回显自带 dataUrl 时直接用，读失败静默（附件可能被清理）。 */
function AttachmentThumb({ attachment }: { attachment: LocalAgentImageAttachment }) {
  const [src, setSrc] = useState<string | null>(attachment.dataUrl ?? null)
  const [previewOpen, setPreviewOpen] = useState(false)
  useEffect(() => {
    if (attachment.dataUrl || !attachment.path) return
    let cancelled = false
    void window.electronAPI
      .readLocalImageAsDataUrl(attachment.path)
      .then((data) => {
        if (!cancelled) setSrc(data)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [attachment.path, attachment.dataUrl])
  return (
    <>
      <button type="button" disabled={!src} className="h-24 w-24 cursor-zoom-in overflow-hidden rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40 disabled:cursor-default" title={attachment.name} aria-label={attachment.name} onClick={() => src && setPreviewOpen(true)}>
        {src ? <img src={src} alt={attachment.name} className="h-full w-full object-cover" draggable={false} /> : null}
      </button>
      <AgentImageLightbox preview={previewOpen && src ? { src, name: attachment.name } : null} onClose={() => setPreviewOpen(false)} />
    </>
  )
}

/** 用户消息里的文件附件：项目内路径可点击，在工作区右栏打开（文件预览 / 文件夹定位）。 */
function FileMessageChip({ file, onOpen }: { file: LocalAgentFileAttachment; onOpen?: (file: LocalAgentFileAttachment) => void }) {
  const { t } = useI18n()
  const isDirectory = file.kind === 'directory'
  const canOpen = Boolean(onOpen && file.relativePath)
  const chipClassName = `inline-flex h-8 max-w-[280px] items-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/55 px-2.5 text-left text-[11px] text-[color:var(--color-foreground)] ${canOpen ? 'cursor-pointer transition-colors hover:border-[color:var(--color-primary)]/45 hover:bg-[color:var(--color-accent)]' : ''}`
  const chipContent = (
    <>
      {isDirectory ? <Folder className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} /> : <FileIcon path={file.relativePath ?? file.name} className="h-4 w-4 shrink-0" />}
      <span className="truncate">
        {file.name}
        {isDirectory ? '/' : ''}
      </span>
      {file.relativePath ? null : <span className="shrink-0 text-[10px] text-[color:var(--color-warning)]">{t('localAgent.fileOutsideProject')}</span>}
    </>
  )
  return (
    <Tooltip content={<span className="block break-all font-mono">{file.path}</span>} className="min-w-0">
      {canOpen ? (
        <button type="button" className={chipClassName} aria-label={file.name} onClick={() => onOpen?.(file)}>
          {chipContent}
        </button>
      ) : (
        <span className={chipClassName}>{chipContent}</span>
      )}
    </Tooltip>
  )
}

const USER_BUBBLE_COLLAPSED_HEIGHT = 120

function UserMessage({
  message,
  pending = false,
  onEdit,
  onOpenAttachmentFile,
  onOpenContextNote,
  forceMeta = false,
}: {
  message: LocalAgentMessage
  pending?: boolean
  onEdit?: (content: string) => void
  onOpenAttachmentFile?: (file: LocalAgentFileAttachment) => void
  onOpenContextNote?: (note: LocalAgentContextNote) => void
  forceMeta?: boolean
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  /** 展开后的目标高度：max-height 要有个具体值才能过渡。 */
  const [contentHeight, setContentHeight] = useState(0)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const content = message.content.trim()

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  // scrollHeight 在 max-height 裁剪下仍返回完整内容高度，用它判断是否需要折叠入口。
  useLayoutEffect(() => {
    const element = bubbleRef.current
    if (!element) return
    const measure = () => {
      setOverflowing(element.scrollHeight > USER_BUBBLE_COLLAPSED_HEIGHT + 1)
      setContentHeight(element.scrollHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const copyMessage = () => {
    void navigator.clipboard
      .writeText(message.content)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }

  const toggleExpanded = () => {
    const selection = window.getSelection()
    const anchor = selection?.anchorNode
    if (selection && !selection.isCollapsed && anchor && bubbleRef.current?.contains(anchor)) return
    setExpanded((value) => !value)
  }

  // 只有溢出时才把气泡变成可交互折叠控件；其余时候保持普通文本，避免读屏误报按钮。
  const bubbleInteractionProps = overflowing
    ? {
        role: 'button' as const,
        tabIndex: 0,
        'aria-expanded': expanded,
        onClick: toggleExpanded,
        onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggleExpanded()
        },
      }
    : {}

  return (
    <div data-agent-message-id={message.id} className={`group flex scroll-mt-6 flex-col items-end gap-1 ${pending ? 'agent-echo-enter' : ''}`}>
      {message.attachments?.length ? (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-2">
          {message.attachments.map((attachment) => (
            <AttachmentThumb key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {message.files?.length ? (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">
          {message.files.map((file) => (
            <FileMessageChip key={file.id} file={file} onOpen={onOpenAttachmentFile} />
          ))}
        </div>
      ) : null}
      {message.contextNotes?.length ? (
        // 发出去之后仍然能看到这条消息引用了哪些标签 / 标注；标签点一下就能把页面切回来。
        <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">
          {message.contextNotes.map((note) => (
            <AgentContextNoteChip key={note.id} note={note} onOpen={onOpenContextNote} />
          ))}
        </div>
      ) : null}
      {message.content.trim() ? (
        <Tooltip content={t(expanded ? 'localAgent.messageActions.collapse' : 'localAgent.messageActions.expand')} disabled={!overflowing} delayMs={120} interactive={false} className="flex max-w-[78%]">
          <div
            ref={bubbleRef}
            {...bubbleInteractionProps}
            className={`relative min-w-0 rounded-[20px] bg-[color:var(--color-accent)]/55 px-4 py-3 text-sm leading-6 text-[color:var(--color-foreground)] whitespace-pre-wrap break-words ${overflowing ? 'cursor-pointer overflow-hidden outline-none transition-[max-height] duration-300 ease-out focus-visible:ring-2 focus-visible:ring-[color:var(--color-primary)]/35' : ''}`}
            style={overflowing ? { maxHeight: expanded ? contentHeight + 2 : USER_BUBBLE_COLLAPSED_HEIGHT } : undefined}
          >
            {message.content}
            {overflowing && !expanded ? (
              <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 flex h-10 items-end justify-center pb-1" style={{ background: 'linear-gradient(to top, color-mix(in srgb, var(--color-accent) 55%, var(--color-background)), transparent)' }}>
                <ChevronDown className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              </span>
            ) : null}
          </div>
        </Tooltip>
      ) : null}
      {!pending ? (
        <div className={`flex items-center gap-1.5 pr-1 text-[11px] text-[color:var(--color-muted-foreground)] ${forceMeta ? 'opacity-100' : 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'}`}>
          {content && onEdit ? (
            <button
              type="button"
              onClick={() => onEdit(message.content)}
              title={t('localAgent.messageActions.edit')}
              aria-label={t('localAgent.messageActions.edit')}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          ) : null}
          {content ? (
            <button
              type="button"
              onClick={copyMessage}
              title={copied ? t('common.copied') : t('localAgent.messageActions.copy')}
              aria-label={t('localAgent.messageActions.copy')}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[color:var(--color-success)]" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />}
            </button>
          ) : null}
          <span className="ml-0.5 text-[12px] tabular-nums">{formatAgentMessageTime(message.at)}</span>
        </div>
      ) : null}
    </div>
  )
}

/** 压缩分隔行：进行中流式展示摘要并吸底，完成后折叠，点击可再展开。 */
function CompressDivider({ message, components, previewRootRef }: { message: LocalAgentMessage; components: ReturnType<typeof createMarkdownComponents>; previewRootRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const streamRef = useRef<HTMLDivElement | null>(null)
  // 摘要流式面板同样只在用户贴底时跟随，向上翻看时不打扰。
  const streamStickToBottomRef = useRef(true)
  const pending = message.pending === true
  const summary = message.compressSummary?.trim() ?? ''
  const expandable = Boolean(summary) && !pending
  // 系统提示（护栏提醒等）单行显示：按实际可用宽度截断，不允许把对话撑出横向滚动。
  const contentRef = useRef<HTMLSpanElement | null>(null)
  const [contentTruncated, setContentTruncated] = useState(false)

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    const measure = () => setContentTruncated(element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [message.content])

  useEffect(() => {
    if (!pending || !streamStickToBottomRef.current) return
    const element = streamRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [pending, summary])

  const row = (
    <>
      <span className="h-px min-w-8 flex-1 bg-[color:var(--color-border)]" />
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {pending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={1.8} /> : null}
        <Tooltip content={<span className="block whitespace-pre-wrap break-words">{message.content}</span>} disabled={!contentTruncated} interactive={false} className="min-w-0">
          <span ref={contentRef} className="block min-w-0 truncate">
            {message.content}
          </span>
        </Tooltip>
        {expandable ? <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.8} /> : null}
      </span>
      <span className="h-px min-w-8 flex-1 bg-[color:var(--color-border)]" />
    </>
  )
  const panelClassName = 'ml-1.5 max-h-[min(40vh,240px)] overflow-y-auto border-l border-[color:var(--color-border)] pl-3'
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          title={t(open ? 'localAgent.hideDetail' : 'localAgent.showDetail')}
          className="agent-compress-divider relative flex w-full items-center gap-3 py-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
          onClick={() => setOpen((current) => !current)}
        >
          {row}
        </button>
      ) : (
        <div className={`agent-compress-divider relative flex items-center gap-3 py-1 text-[11px] text-[color:var(--color-muted-foreground)] ${pending ? 'agent-compress-divider--pending' : ''}`}>{row}</div>
      )}
      {pending && summary ? (
        <div
          ref={streamRef}
          onScroll={() => {
            const element = streamRef.current
            if (!element) return
            streamStickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
          }}
          className={`${panelClassName} text-xs leading-6 whitespace-pre-wrap break-words text-[color:var(--color-muted-foreground)]`}
        >
          {summary}
        </div>
      ) : (
        <Collapse open={expandable && open}>
          <div className={panelClassName}>
            <article className="agent-markdown code-markdown-content text-xs leading-6 text-[color:var(--color-muted-foreground)]">
              <MarkdownPreviewSurface components={components} content={summary} forceRenderAllBlocks previewRootRef={previewRootRef} />
            </article>
          </div>
        </Collapse>
      )}
    </div>
  )
}

/** 旧记录没有 errorCode：按错误原文尽力归类（网络/超时），其余交给通用文案。 */
function deriveErrorCode(errorCode: string | undefined, error: string | null | undefined): string | undefined {
  const text = error?.toLowerCase() ?? ''
  // 修复前落盘的 Endpoint.AccessDenied 被标成 auth：按原文纠正，历史失败卡也能显示正确标题。
  if (text && /endpoint access denied|endpoint\.accessdenied/.test(text)) return 'endpoint-unavailable'
  if (errorCode) return errorCode
  if (!text) return undefined
  if (/fetch failed|econnreset|econnrefused|etimedout|enotfound|socket hang up|getaddrinfo|eai_again|network/.test(text)) return 'network'
  if (/timed?\s?out|timeout/.test(text)) return 'timeout'
  return undefined
}

/** 单轮失败卡：紧跟在失败轮次的产出之后渲染（成功的历史轮次不受影响）。 */
function TurnFailureBlock({ failure, durationMs }: { failure: AgentTurnFailure; durationMs: number | null }) {
  const { t } = useI18n()
  const interruption = parseLocalAgentRunInterruption(failure.error)
  const text = (() => {
    const error = failure.error
    if (!error) return ''
    if (interruption?.kind === 'app-restart') return t('localAgent.runError.appRestart')
    if (interruption?.kind === 'agent-disabled') return t('localAgent.runError.agentDisabled')
    if (interruption?.kind === 'worker-exit') {
      return typeof interruption.code === 'number' ? t('localAgent.runError.workerExit', { code: String(interruption.code) }) : t('localAgent.runError.workerExitUnknown')
    }
    return error
  })()
  const duration = durationMs === null ? '' : formatAgentTurnDuration(durationMs, t)
  const hasProgress = failure.step > 0 || failure.changeCount > 0
  // 失败标题按分类本地化；未知/旧记录仍回落到通用「运行失败」。
  const code = deriveErrorCode(failure.errorCode, failure.error)
  const titleKey = interruption ? 'localAgent.runInterrupted' : code ? `localAgent.runFailure.${code}` : 'localAgent.runFailed'
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[color:var(--color-destructive)]">
        <AlertCircle className="h-3.5 w-3.5" strokeWidth={1.8} />
        {t(titleKey)}
      </span>
      <p className="whitespace-pre-wrap break-words text-sm leading-7 text-[color:var(--color-foreground)]">{text}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[color:var(--color-muted-foreground)]">
        {hasProgress ? (
          <>
            <span>{t('localAgent.stepProgress', { current: String(failure.step) })}</span>
            <span>{t('localAgent.changeCount', { count: String(failure.changeCount) })}</span>
          </>
        ) : (
          <span>{t('localAgent.runFailureMeta.none')}</span>
        )}
        {(failure.retryAttempts ?? 0) > 0 ? <span>{t('localAgent.runFailure.retried', { count: String(failure.retryAttempts) })}</span> : null}
        {duration ? <span>{t('localAgent.runFailureMeta.duration', { duration })}</span> : null}
      </div>
      {failure.notDelivered ? <span className="text-[10.5px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.runFailure.notDelivered')}</span> : null}
    </div>
  )
}

function AgentRetryLine({ retry }: { retry: LocalAgentRetryState }) {
  const { t } = useI18n()
  const { until } = retry
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [until])
  const remaining = until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0
  return (
    <div className={`relative inline-flex max-w-full items-center gap-2 self-start rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-3 py-1.5 text-[11px] text-[color:var(--color-muted-foreground)] ${remaining > 0 ? 'agent-run-sweep overflow-hidden' : ''}`}>
      <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-primary)] [animation-duration:1.6s]" strokeWidth={1.8} />
      <span className="shrink-0 font-medium text-[color:var(--color-foreground)]">{t(`localAgent.retry.reason.${retry.errorCode}`)}</span>
      <span className="h-2.5 w-px shrink-0 bg-[color:var(--color-border)]" aria-hidden="true" />
      <span className="min-w-0 truncate tabular-nums">{remaining > 0 ? t('localAgent.retry.waiting', { seconds: String(remaining), attempt: String(retry.attempt), max: String(retry.maxRetries) }) : t('localAgent.retry.connecting', { attempt: String(retry.attempt), max: String(retry.maxRetries) })}</span>
    </div>
  )
}

/**
 * 空态（未选回合）放在包装层：主体需要用到虚拟滚动 hook，而 hooks 不能出现在提前 return 之后。
 */
export function AgentConversation(props: AgentConversationProps) {
  const { t } = useI18n()
  if (!props.detail) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]">
          <BotMessageSquare className="h-5 w-5" strokeWidth={1.6} />
        </span>
        <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('localAgent.selectRun')}</p>
        <p className="max-w-[320px] text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.selectRunHint')}</p>
      </div>
    )
  }
  return <AgentConversationBody {...props} detail={props.detail} />
}

function AgentConversationBody({
  detail,
  projectPath,
  approvalPending = false,
  pendingReply = false,
  pendingMessageId = null,
  timeline,
  onPinnedToBottomChange,
  followControllerRef,
  onOpenFile,
  onOpenChangesOverview,
  changesOverviewOpen = false,
  onOpenAttachmentFile,
  onOpenContextNote,
  railCollapsed = false,
  onEditUserMessage,
}: AgentConversationProps & { detail: LocalAgentRunDetail }) {
  const { t } = useI18n()
  const themeMode = useEffectiveTheme()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollLockRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 用户是否停在底部：只有贴底时才跟随新内容，向上翻看历史时不打扰。
  const stickToBottomRef = useRef(true)
  // 同一份意图也进 state：工作过程折叠要在渲染期读它，决定能不能自动收起。
  const [followBottom, setFollowBottomState] = useState(true)
  const metaRevealTimerRef = useRef<number | null>(null)
  const [showScrollButton, setShowScrollButton] = useState(false)
  // 吸底锁提示：跟随状态只在翻转时上报，输入框 header 才不会跟着滚动事件重渲染。
  // 回调存 ref：页面每次渲染都会传新函数，下面的 effect 不必因此重挂。
  const pinnedToBottomRef = useRef(true)
  const pinnedToBottomChangeRef = useRef(onPinnedToBottomChange)
  pinnedToBottomChangeRef.current = onPinnedToBottomChange
  const publishPinnedToBottom = (next: boolean, force = false) => {
    if (!force && pinnedToBottomRef.current === next) return
    pinnedToBottomRef.current = next
    pinnedToBottomChangeRef.current?.(next)
  }
  /** 改变「跟随底部」意图的唯一入口：ref、渲染态与对外提示一起翻转。 */
  const setFollowBottom = (next: boolean) => {
    stickToBottomRef.current = next
    setFollowBottomState(next)
    publishPinnedToBottom(next)
  }
  // 时间线定位落地时，连带把该轮平时 hover 才显示的元信息亮出来。
  const [locatedMessageId, setLocatedMessageId] = useState<string | null>(null)
  /** 定位要用的“消息 → 块下标”，以及虚拟滚动实例：两者都在 render 后才有值，事件里按需读。 */
  const blockIndexOfMessageRef = useRef<(messageId: string) => number>(() => -1)
  const virtualizerRef = useRef<ReturnType<typeof useVirtualRows<ReactNode>>['virtualizer'] | null>(null)
  // 滚动状态更新合并到帧：滚动事件每秒几十次，每次都 setState 会让整段会话重渲染。
  const scrollFrameRef = useRef<number | null>(null)
  const followFrameRef = useRef<number | null>(null)
  /** 我们自己写入的 scrollTop：滚动事件仍停在这里，就不是用户在翻看历史。 */
  const autoScrollTopRef = useRef<number | null>(null)
  /** 上一次 scroll 处理时看到的内容高度：用来区分「用户自己滚」和「内容长高/变矮」。 */
  const lastScrollHeightRef = useRef(0)
  /** 上一次 scroll 处理时的 scrollTop：变小才是用户往上滚。 */
  const lastScrollTopRef = useRef(0)
  /** 上一次跟随检查时的内容高度：用来分辨「长高」和「折叠收起变矮」。 */
  const lastFollowHeightRef = useRef(0)
  /** 贴底跟随的缓动循环：内容一批批长出来时平滑追上，而不是每一批跳一下。 */
  const followRafRef = useRef<number | null>(null)
  // 正文里可识别的位置都能落到工作区：内联引用（修正后的 `path:行号`）走 transcript-ref 协议，
  // 模型自己写的 Markdown 相对链接走项目文件点击，两者最终都交给 onOpenFile（右 rail 预览）。
  const handleInternalLinkClick = useCallback(
    (href: string) => {
      const target = parseProjectFileRefHref(href)
      if (target) onOpenFile?.(target.relativePath, target.line)
    },
    [onOpenFile],
  )
  const handleProjectFileLinkClick = useCallback(
    (relativePath: string, _rootRelativeFallback?: string | null, line?: number) => {
      onOpenFile?.(relativePath, line ?? null)
    },
    [onOpenFile],
  )
  const components = useMemo(
    () =>
      createMarkdownComponents({
        activeRelativePath: null,
        enableMarkdownSyntaxHighlight: true,
        onInternalLinkClick: handleInternalLinkClick,
        onProjectFileLinkClick: handleProjectFileLinkClick,
        projectPath,
        themeMode,
      }),
    [handleInternalLinkClick, handleProjectFileLinkClick, projectPath, themeMode],
  )
  // 每轮用户消息 id → 该轮 run 统计（助手元信息卡：状态/耗时/模型调用）。
  const turnMetaByAnchor = useMemo(() => {
    const map = new Map<string, AgentTurnSegmentMeta>()
    for (const item of timeline ?? []) map.set(item.anchorMessageId, { status: item.status, durationMs: item.durationMs, modelCalls: item.modelCalls })
    return map
  }, [timeline])
  // 失败卡跟着失败的那一轮走：中间轮失败、后面的轮次成功时也能就地看到原因。
  const turnFailureByAnchor = useMemo(() => {
    const map = new Map<string, { failure: AgentTurnFailure; durationMs: number | null }>()
    for (const item of timeline ?? []) if (item.failure) map.set(item.anchorMessageId, { failure: item.failure, durationMs: item.durationMs })
    return map
  }, [timeline])
  // 每轮结束后的改动大卡片：只在轮次跑完后出现，运行中不抢流式产出的位置。
  const turnChangesByAnchor = useMemo(() => {
    const map = new Map<string, AgentTurnChangedFile[]>()
    for (const item of timeline ?? []) {
      if (isLocalAgentRunActive(item.status)) continue
      map.set(item.anchorMessageId, aggregateTurnChangedFiles(item.changes))
    }
    return map
  }, [timeline])
  const status = detail?.summary.status
  // 自动重连只作用于当前展示的这一轮 run；收到消息/状态推进后由 store 清除。
  const retryState = useAppStore((s) => (detail ? s.localAgentRetryByRunId[detail.summary.id] : undefined))

  /** 贴底按钮只在翻转时更新：值没变就不重渲染整段会话。 */
  const applyScrollState = (fromBottom: number) => {
    const next = fromBottom > 240
    setShowScrollButton((current) => (current === next ? current : next))
  }

  /** 立刻贴底，并记住这次写入，后面的滚动事件不会把它误判成用户在翻看历史。 */
  const stickToBottom = () => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    autoScrollTopRef.current = element.scrollTop
  }

  /**
   * 贴底跟随的缓动版：每帧向“底部”靠一段，直到追上。
   * 内容是一批批长出来的（流式 token、markdown 重排、工具卡落地），直接写到底部会变成一帧一跳；
   * 缓动让滚动自己滑过去，看着是「我们在往上滚」，而不是「内容把画面顶上去」。
   */
  const startFollowLoop = () => {
    if (followRafRef.current !== null) return
    const step = () => {
      const element = scrollRef.current
      if (!element || !stickToBottomRef.current || scrollLockRef.current !== null) {
        followRafRef.current = null
        return
      }
      const target = element.scrollHeight - element.clientHeight
      const delta = target - element.scrollTop
      if (Math.abs(delta) <= 0.5) {
        element.scrollTop = target
        autoScrollTopRef.current = target
        followRafRef.current = null
        return
      }
      element.scrollTop = element.scrollTop + delta * 0.28
      autoScrollTopRef.current = element.scrollTop
      followRafRef.current = window.requestAnimationFrame(step)
    }
    followRafRef.current = window.requestAnimationFrame(step)
  }

  useEffect(() => {
    // 切换会话或开始新一轮时定位到最新，并重新进入跟随状态。
    stickToBottomRef.current = true
    // force 一次：页面上的初始状态是「未知」，挂载后要立刻显示成已吸附。
    publishPinnedToBottom(true, true)
    stickToBottom()
    setShowScrollButton(false)
  }, [detail?.summary.id])

  // 贴底跟随要观察两个盒子，缺一个就会出现「被顶上去之后再不吸附」：
  // - 内容盒：逐字输出、工具卡展开、图片落位，新内容会把自己长到视口外；
  // - 滚动视口：底部区域（审批卡、计划条、待发送队列、输入框）长高时对话区变矮，
  //   内容一像素没变、离底距离却变大了，这是布局变化把滚动条顶上去的那一类。
  useEffect(() => {
    const content = contentRef.current
    const viewport = scrollRef.current
    if (!content || !viewport || typeof ResizeObserver === 'undefined') return
    const schedule = () => {
      // 回调里只排队不测量：连续增长时同步布局会拖慢滚动，也会踩 ResizeObserver 循环告警。
      if (followFrameRef.current !== null) return
      followFrameRef.current = window.requestAnimationFrame(() => {
        followFrameRef.current = null
        const element = scrollRef.current
        if (!element) return
        // 平滑滚动期间不抢：落点由 scrollToBottom 的解锁时机统一校准。
        if (scrollLockRef.current !== null) return
        // 贴底时：变高用缓动追上，变矮（折叠收起）立刻贴底。
        // 变矮如果也缓动，布局先缩上去、滚动再慢慢跟下来，就会看到正文「先靠上去、又被顶下来、再回去」。
        // 没贴底时一概不动 scrollTop：展开/关闭不能让滚动条自己往上跳。
        const height = element.scrollHeight
        const shrank = height < lastFollowHeightRef.current - 1
        lastFollowHeightRef.current = height
        if (stickToBottomRef.current) {
          if (shrank) {
            if (followRafRef.current !== null) {
              window.cancelAnimationFrame(followRafRef.current)
              followRafRef.current = null
            }
            stickToBottom()
          } else {
            startFollowLoop()
          }
        }
        applyScrollState(element.scrollHeight - element.scrollTop - element.clientHeight)
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(content)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [detail?.summary.id])

  // 发消息是最强的「请跟着我」信号：哪怕此前在翻历史，也立刻回到最新。
  const lastUserMessageId = useMemo(() => {
    const messages = detail?.messages ?? []
    for (let index = messages.length - 1; index >= 0; index -= 1) if (messages[index].role === 'user') return messages[index].id
    return null
  }, [detail?.messages])

  useEffect(() => {
    if (!lastUserMessageId) return
    setFollowBottom(true)
    setShowScrollButton(false)
    stickToBottom()
  }, [lastUserMessageId])

  useEffect(() => {
    return () => {
      if (scrollLockRef.current !== null) clearTimeout(scrollLockRef.current)
      if (metaRevealTimerRef.current !== null) clearTimeout(metaRevealTimerRef.current)
      if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current)
      if (followFrameRef.current !== null) window.cancelAnimationFrame(followFrameRef.current)
      if (followRafRef.current !== null) window.cancelAnimationFrame(followRafRef.current)
    }
  }, [])

  const handleScroll = () => {
    if (scrollFrameRef.current !== null) return
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      const element = scrollRef.current
      if (!element || scrollLockRef.current !== null) return
      // 缓动跟随正在自己写 scrollTop：这些滚动事件不改跟随意图。
      if (followRafRef.current !== null) return
      // 自己刚写到这里的滚动（含浏览器滚动锚定的补偿）不算用户离开底部：
      // 否则流式输出会把自己顶出跟随状态，然后就再也不跟了。这个豁免只作用于紧随其后的这一次事件。
      const auto = autoScrollTopRef.current
      if (auto !== null) {
        autoScrollTopRef.current = null
        if (Math.abs(element.scrollTop - auto) <= 2) return
      }
      const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
      // 内容高度同时在变时，位置变化是布局造成的（一批工具卡落地、虚拟行实测、折叠收起后的夹取），
      // 不拿它改跟随意图。只有「高度没变、位置自己往上走了」才算用户的手（滞轮上滚另有同步解除），
      // 否则一次工具批量落地就会被当成「用户离开了底部」，然后一直停在半路。
      const heightChanged = element.scrollHeight !== lastScrollHeightRef.current
      const movedUp = element.scrollTop < lastScrollTopRef.current - 1
      lastScrollHeightRef.current = element.scrollHeight
      lastScrollTopRef.current = element.scrollTop
      if (!heightChanged) setFollowBottom(movedUp ? false : fromBottom < 48)
      applyScrollState(fromBottom)
    })
  }

  // 平滑滚动期间会连续触发 onScroll；短暂锁住跟随与按钮状态，避免点完又闪回来。
  const scrollToBottom = () => {
    const element = scrollRef.current
    if (!element) return
    setShowScrollButton(false)
    // 点「回到最新」就是明确要求贴底：先把意图落下来，解锁时按这个意图校准。
    setFollowBottom(true)
    if (scrollLockRef.current !== null) clearTimeout(scrollLockRef.current)
    scrollLockRef.current = setTimeout(() => {
      scrollLockRef.current = null
      const current = scrollRef.current
      if (!current) return
      // 滚动途中可能有新内容把落点顶偏，也可能还没滚完：补到最新，保证点完就真的在底部。
      if (stickToBottomRef.current) current.scrollTop = current.scrollHeight
      const fromBottom = current.scrollHeight - current.scrollTop - current.clientHeight
      setFollowBottom(fromBottom < 48)
      // 已经贴底：把这次落点记成自动滚动，避免解锁瞬间的滚动事件把它当成用户离开。
      autoScrollTopRef.current = stickToBottomRef.current ? current.scrollTop : null
      applyScrollState(fromBottom)
    }, 450)
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }

  // 吸底锁的反向控制：每次渲染刷新控制器，点锁时用到的就是最新的滚动状态。
  useEffect(() => {
    if (!followControllerRef) return
    followControllerRef.current = {
      setPinnedToBottom: (pinned) => {
        // 重新吸附复用「回到最新」的平滑滚动与落点校准。
        if (pinned) {
          scrollToBottom()
          return
        }
        // 解锁只改意图、不动阅读位置；顺手清掉可能在跑的贴底校准，否则它 450ms 后会把锁重新按回去。
        if (scrollLockRef.current !== null) {
          clearTimeout(scrollLockRef.current)
          scrollLockRef.current = null
        }
        autoScrollTopRef.current = null
        setFollowBottom(false)
      },
    }
    return () => {
      followControllerRef.current = null
    }
  })

  /** 时间线定位：滚到某一轮的用户消息；进入视口后才扫一次光提示落点。 */
  const scrollToTurn = useCallback((messageId: string) => {
    // 虚拟列表里目标行可能还没挂载：先按 index 滚过去，再逐帧等它出现。
    setFollowBottom(false)
    const index = blockIndexOfMessageRef.current(messageId)
    if (index >= 0) virtualizerRef.current?.scrollToIndex(index, { align: 'start' })

    const flash = (attempt: number) => {
      const element = scrollRef.current?.querySelector<HTMLElement>(`[data-agent-message-id="${CSS.escape(messageId)}"]`)
      if (!element) {
        if (attempt < 12) window.requestAnimationFrame(() => flash(attempt + 1))
        return
      }
      element.classList.remove('agent-message-locate-flash')
      void element.offsetWidth
      element.classList.add('agent-message-locate-flash')
      window.setTimeout(() => element.classList.remove('agent-message-locate-flash'), 1300)
      // 元信息和扫光一起出现，结束后自然回到 hover 显示。
      setLocatedMessageId(messageId)
      if (metaRevealTimerRef.current !== null) clearTimeout(metaRevealTimerRef.current)
      metaRevealTimerRef.current = window.setTimeout(() => {
        metaRevealTimerRef.current = null
        setLocatedMessageId(null)
      }, 1400)
    }
    window.requestAnimationFrame(() => flash(0))
  }, [])

  const trailingMessage = detail.messages[detail.messages.length - 1]
  // 流式期间末尾是正在增长的 assistant 消息；此时用光标替代等待点，避免两套反馈并存。
  const streamingTail = status === 'running' && !approvalPending && trailingMessage?.role === 'assistant' && Boolean(trailingMessage.content.trim() || trailingMessage.reasoning?.trim())
  const streamTool = status === 'running' && !approvalPending ? trailingMessage?.stream : undefined
  const streamToolInfo: LocalAgentToolInfo | null = streamTool
    ? {
        callId: streamTool.callId ?? streamTool.name,
        name: streamTool.name,
        source: 'builtin',
        status: 'running',
        ...(streamTool.target ? { target: streamTool.target } : {}),
        ...(streamTool.params?.length ? { params: streamTool.params } : {}),
        summary: t('localAgent.toolStream.preparing', { chars: String(streamTool.arguments) }),
      }
    : null
  const runActive = status === 'running' || status === 'waiting-approval'
  // 失败轮次里的遗留工具态按 interrupted 展示：按轮判定，不依赖整个对话的最新状态。
  const failedMessageIds = new Set<string>()
  let trackingAnchor: string | null = null
  for (const message of detail.messages) {
    if (message.role === 'user') {
      trackingAnchor = message.id
      continue
    }
    if (message.role === 'system') {
      trackingAnchor = null
      continue
    }
    if (trackingAnchor && turnFailureByAnchor.has(trackingAnchor)) failedMessageIds.add(message.id)
  }

  const blocks: ReactNode[] = []
  // update_plan 只作为输入框上方的计划条展示，不进对话流；计数与工具分组一并排除。
  const visibleMessages = detail.messages
    .filter((message) => !(message.role === 'tool' && message.tool?.name === 'update_plan'))
    .map((message) => ((failedMessageIds.has(message.id) || (!timeline?.length && status === 'failed')) && message.tool && (message.tool.status === 'running' || message.tool.status === 'waiting-approval') ? { ...message, tool: { ...message.tool, status: 'interrupted' as const } } : message))
  const trailingVisibleId = visibleMessages[visibleMessages.length - 1]?.id
  // 系统提示后紧跟的是什么，决定它是不是轮末：后面还有这一轮的产出（正文/工具）→ 一轮中间，
  // 耗时留给后面的段落；后面是下一个用户消息或已到末尾 → 这一轮在这里结束。
  const systemEndsTurn = new Map<string, boolean>()
  visibleMessages.forEach((message, index) => {
    if (message.role !== 'system') return
    const next = visibleMessages.slice(index + 1).find((item) => item.role !== 'system')
    systemEndsTurn.set(message.id, !next || next.role === 'user')
  })
  // 一轮只出一张失败卡：轮末与循环收尾都会尝试渲染，用 Set 去重。
  const renderedFailureAnchors = new Set<string>()
  // 改动卡片同理：系统提示切断的多段会在同一轮重复收尾，同一轮只挂一次。
  const renderedChangeAnchors = new Set<string>()
  const renderTurnFailure = (anchorId: string | null): ReactNode => {
    if (!anchorId || renderedFailureAnchors.has(anchorId)) return null
    const hit = turnFailureByAnchor.get(anchorId)
    if (!hit) return null
    renderedFailureAnchors.add(anchorId)
    return <TurnFailureBlock key={`failure-${anchorId}`} failure={hit.failure} durationMs={hit.durationMs} />
  }
  /** 该轮跑完后列出它改过的文件（整轮只出一张大卡片）；没有改动就没有这块。 */
  const renderTurnChanges = (anchorId: string | null): ReactNode => {
    if (!anchorId || renderedChangeAnchors.has(anchorId)) return null
    const files = turnChangesByAnchor.get(anchorId)
    if (!files || files.length === 0) return null
    renderedChangeAnchors.add(anchorId)
    return <AgentTurnChangesCard key={`changes-${anchorId}`} files={files} onOpen={onOpenChangesOverview} expanded={changesOverviewOpen} />
  }
  // 一个用户轮内的助手产出合并成一段：思考与工具按工作过程分段折叠，正文直接渲染。
  // 一轮被系统提示（停滞提醒、压缩摘要）切成多段时，每段都带上这一轮的耗时：
  // 用户从哪一块看都能知道这轮花了多久；失败卡与改动卡则只在这一轮真正结束时各出一张。
  // 每块自己的耗时 = 上一段边界 → 这一段边界（上一段首条/边界消息时间）；最后一块补到轮末，
  // 于是同一轮各块相加正好等于整轮总耗时。
  const flushSegment = (segment: LocalAgentMessage[], meta: AgentTurnSegmentMeta | null, anchorId: string | null, turnEnd = true, boundaryAt: number | null = null) => {
    const turnEndAt = meta && meta.durationMs !== null && turnStartAt !== null ? turnStartAt + meta.durationMs : null
    const endedAt = turnEnd ? (turnEndAt ?? boundaryAt) : boundaryAt
    const segmentDurationMs = segmentStartAt !== null && endedAt !== null && endedAt > segmentStartAt ? endedAt - segmentStartAt : null
    if (segment.length > 0) {
      const isTrailing = segment[segment.length - 1].id === trailingVisibleId
      blocks.push(
        <AgentTurnSegment
          key={`turn-${segment[0].id}`}
          messages={segment}
          components={components}
          projectPath={projectPath}
          previewRootRef={scrollRef}
          trailing={isTrailing}
          live={isTrailing && runActive && !approvalPending}
          running={isTrailing && runActive}
          streamTool={isTrailing ? streamToolInfo : null}
          meta={meta}
          segmentDurationMs={segmentDurationMs}
          showTurnTotal={turnEnd && turnSegmentCount > 0}
          pinnedToBottom={followBottom}
          forceMeta={anchorId !== null && anchorId === locatedMessageId}
        />,
      )
      turnSegmentCount += 1
    }
    if (segmentStartAt !== null && endedAt !== null && endedAt > segmentStartAt) segmentStartAt = endedAt
    if (!turnEnd) return
    const failure = renderTurnFailure(anchorId)
    if (failure) blocks.push(failure)
    const changes = renderTurnChanges(anchorId)
    if (changes) blocks.push(changes)
  }
  let segment: LocalAgentMessage[] = []
  let segmentMeta: AgentTurnSegmentMeta | null = null
  let segmentAnchorId: string | null = null
  // 分段耗时用的边界：turnStartAt 是本轮起点（首条用户消息时间），segmentStartAt 是当前这一块的起点，
  // turnSegmentCount 记本轮已经切出几块（用于判断要不要额外标一次整轮总耗时）。
  let turnStartAt: number | null = null
  let segmentStartAt: number | null = null
  let turnSegmentCount = 0
  for (const message of visibleMessages) {
    if (message.role === 'user') {
      // 有自己 run 的用户消息才是新一轮开始；插队消息（user-steer）没有 run，属于当前还在跑的这一轮。
      const ownMeta = turnMetaByAnchor.get(message.id) ?? null
      // 发送回显/队列消息先到、run 还没落盘时，上一轮其实已经结束：这里必须按新一轮开头收尾，
      // 否则上一轮的改动大卡片会被跳过、新消息先占住卡片的位置，run 落盘后卡片插回来消息又往下跳。
      const startsTurn = isLocalAgentTurnStart(ownMeta !== null, segmentMeta?.status ?? null)
      flushSegment(segment, segmentMeta, segmentAnchorId, startsTurn, message.at)
      segment = []
      if (ownMeta) {
        segmentMeta = ownMeta
        segmentAnchorId = message.id
        turnStartAt = message.at
        turnSegmentCount = 0
      } else if (startsTurn || segmentAnchorId === null) {
        // 时间线尚未就绪或回显先到：仍按新的一轮起算，后续产出不会挂到上一轮的耗时与改动上。
        segmentMeta = null
        segmentAnchorId = message.id
        turnStartAt = message.at
        turnSegmentCount = 0
      }
      segmentStartAt = message.at
      blocks.push(<UserMessage key={message.id} message={message} pending={message.id === pendingMessageId} onEdit={onEditUserMessage} onOpenAttachmentFile={onOpenAttachmentFile} onOpenContextNote={onOpenContextNote} forceMeta={message.id === locatedMessageId} />)
      continue
    }
    if (message.role === 'system') {
      if (!message.content.trim()) continue
      // 系统提示（停滞提醒 / 压缩摘要）只切断渲染：是否结束这一轮由前后产出决定，
      // 这里不能清空 segmentMeta / segmentAnchorId，否则分隔行之后的产出会丢掉耗时与失败归属。
      const endsTurn = systemEndsTurn.get(message.id) ?? true
      flushSegment(segment, segmentMeta, segmentAnchorId, endsTurn, message.at)
      segment = []
      // 这一轮还会继续（后面还有本轮的产出）：下一块从这里起算。
      if (!endsTurn) segmentStartAt = message.at
      blocks.push(<CompressDivider key={message.id} message={message} components={components} previewRootRef={scrollRef} />)
      continue
    }
    segment.push(message)
  }
  flushSegment(segment, segmentMeta, segmentAnchorId, true, null)
  // 最新一轮失败若已就地渲染（timeline 提供了该轮失败信息），不再重复显示底部兜底卡。
  const latestFailureInline = (timeline ?? []).some((item) => item.id === detail.summary.id && Boolean(item.failure))
  // 真虚拟滚动：只挂载视口内的块，块高由 measureElement 实测（正文流式变长/卡展开都会重测）。
  const virtualRows = useVirtualRows({
    scrollRef,
    items: blocks,
    getItemKey: (block, index) => (isValidElement(block) && block.key !== null ? String(block.key) : `block-${index}`),
    estimateSize: () => 220,
    gap: 20,
    // 滚动由这里的跟随/锚定统一写：关掉虚拟器自带的行高变化补偿，
    // 否则折叠收起的那几帧两个写者抢 scrollTop，正文就会跳。
    adjustScrollOnItemResize: false,
  })
  virtualizerRef.current = virtualRows.virtualizer
  blockIndexOfMessageRef.current = (messageId) => blocks.findIndex((block) => isValidElement(block) && String(block.key) === messageId)

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={(event) => {
          // 用户向上滚就是主动离开底部：立刻生效，否则流式输出的下一次跟随会把他顶回底部。
          // 内容不满一屏时（scrollTop 已经是 0）滚轮不会移动，这时不该退出跟随。
          if (event.deltaY < 0 && (scrollRef.current?.scrollTop ?? 0) > 0) setFollowBottom(false)
        }}
        className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto px-6 py-6 [overflow-anchor:none] [overscroll-behavior:contain] [scrollbar-gutter:stable_both-edges]"
      >
        <div ref={contentRef} className="mx-auto w-full max-w-[780px]">
          <VirtualRows state={virtualRows} renderItem={(block) => block} />
          <div className="mt-5 flex flex-col gap-5">
            {status === 'failed' && !latestFailureInline && detail.summary.error ? (
              <TurnFailureBlock
                failure={{ status: 'failed', error: detail.summary.error, errorCode: detail.summary.errorCode, retryAttempts: detail.summary.retryAttempts, step: detail.summary.step, changeCount: detail.summary.changeCount }}
                durationMs={detail.summary.endedAt ? Math.max(0, detail.summary.endedAt - detail.summary.startedAt) : null}
              />
            ) : null}
            {/* 底部状态位高度固定：等待接口的「思考中」、自动重连提示都在这一格里切换，
                出现/消失不改变对话高度，也就不会在等接口时把内容顶一下。 */}
            <div className="flex h-7 min-w-0 items-center">
              {retryState && status === 'running' ? (
                <AgentRetryLine retry={retryState} />
              ) : !approvalPending && !streamTool && !streamingTail && (status === 'running' || pendingReply) ? (
                <div className="agent-pending-reply flex min-w-0 items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
                  <AgentStatusIndicator status="running" className="ml-1" />
                  <span className="agent-pending-label">{t('localAgent.thinking')}</span>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      {timeline && timeline.length > 0 ? <AgentTurnTimeline items={timeline} railCollapsed={railCollapsed} onLocate={scrollToTurn} onOpenFile={(relativePath) => onOpenFile?.(relativePath)} /> : null}
      {showScrollButton ? (
        <button
          type="button"
          className="absolute bottom-4 right-5 inline-flex h-8 w-8 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] text-[color:var(--color-muted-foreground)] shadow-[var(--shadow-popover)] backdrop-blur-[10px] transition-colors hover:text-[color:var(--color-foreground)]"
          onClick={scrollToBottom}
          title={t('localAgent.scrollToLatest')}
          aria-label={t('localAgent.scrollToLatest')}
        >
          <ArrowDown className="h-4 w-4" strokeWidth={1.8} />
        </button>
      ) : null}
    </div>
  )
}
