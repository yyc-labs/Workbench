import { AlertCircle, ArrowDown, BotMessageSquare, Check, ChevronDown, Copy, FileText, Folder, Loader2, Pencil } from 'lucide-react'
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentMessage, LocalAgentRunDetail, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { AgentImageLightbox } from './AgentImageLightbox'
import { AgentTurnSegment, type AgentTurnSegmentMeta } from './AgentTurnSegment'
import { AgentTurnTimeline, type AgentTurnTimelineItem } from './AgentTurnTimeline'
import { formatAgentMessageTime } from './agent.ui'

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
  /** 时间线卡片里点改动文件：打开右栏预览。 */
  onOpenFile?: (relativePath: string) => void
  /** 右 rail 折叠时，时间线让开 72px 折叠轨，停在展开按钮左侧。 */
  railCollapsed?: boolean
  /** 用户消息「编辑」：把内容填入输入框（不自动发送）。 */
  onEditUserMessage?: (content: string) => void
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

function FileMessageChip({ file }: { file: LocalAgentFileAttachment }) {
  const { t } = useI18n()
  const isDirectory = file.kind === 'directory'
  return (
    <Tooltip content={<span className="block break-all font-mono">{file.path}</span>} className="min-w-0">
      <span className="inline-flex h-8 max-w-[280px] items-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/55 px-2.5 text-[11px] text-[color:var(--color-foreground)]">
        {isDirectory ? <Folder className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} /> : <FileText className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
        <span className="truncate">
          {file.name}
          {isDirectory ? '/' : ''}
        </span>
        {file.relativePath ? null : <span className="shrink-0 text-[10px] text-[color:var(--color-warning)]">{t('localAgent.fileOutsideProject')}</span>}
      </span>
    </Tooltip>
  )
}

function UserMessage({ message, pending = false, onEdit, forceMeta = false }: { message: LocalAgentMessage; pending?: boolean; onEdit?: (content: string) => void; forceMeta?: boolean }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const content = message.content.trim()

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copyMessage = () => {
    void navigator.clipboard
      .writeText(message.content)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }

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
            <FileMessageChip key={file.id} file={file} />
          ))}
        </div>
      ) : null}
      {message.content.trim() ? <div className="max-w-[78%] rounded-[20px] bg-[color:var(--color-accent)]/55 px-4 py-3 text-sm leading-6 text-[color:var(--color-foreground)] whitespace-pre-wrap break-words">{message.content}</div> : null}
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
  const pending = message.pending === true
  const summary = message.compressSummary?.trim() ?? ''
  const expandable = Boolean(summary) && !pending

  useEffect(() => {
    if (!pending) return
    const element = streamRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [pending, summary])

  const row = (
    <>
      <span className="h-px flex-1 bg-[color:var(--color-border)]" />
      <span className="inline-flex shrink-0 items-center gap-1.5">
        {pending ? <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.8} /> : null}
        {message.content}
        {expandable ? <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.8} /> : null}
      </span>
      <span className="h-px flex-1 bg-[color:var(--color-border)]" />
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
        <div ref={streamRef} className={`${panelClassName} text-xs leading-6 whitespace-pre-wrap break-words text-[color:var(--color-muted-foreground)]`}>
          {summary}
        </div>
      ) : expandable && open ? (
        <div className={panelClassName}>
          <article className="agent-markdown code-markdown-content text-xs leading-6 text-[color:var(--color-muted-foreground)]">
            <MarkdownPreviewSurface components={components} content={summary} forceRenderAllBlocks previewRootRef={previewRootRef} />
          </article>
        </div>
      ) : null}
    </div>
  )
}

export function AgentConversation({ detail, projectPath, approvalPending = false, pendingReply = false, pendingMessageId = null, timeline, onOpenFile, railCollapsed = false, onEditUserMessage }: AgentConversationProps) {
  const { t } = useI18n()
  const themeMode = useEffectiveTheme()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollLockRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const metaRevealTimerRef = useRef<number | null>(null)
  const [showScrollButton, setShowScrollButton] = useState(false)
  // 时间线定位落地时，连带把该轮平时 hover 才显示的元信息亮出来。
  const [locatedMessageId, setLocatedMessageId] = useState<string | null>(null)
  const components = useMemo(() => createMarkdownComponents({ activeRelativePath: null, enableMarkdownSyntaxHighlight: true, projectPath, themeMode }), [projectPath, themeMode])
  // 每轮用户消息 id → 该轮 run 统计（助手元信息卡：状态/耗时/模型调用）。
  const turnMetaByAnchor = useMemo(() => {
    const map = new Map<string, AgentTurnSegmentMeta>()
    for (const item of timeline ?? []) map.set(item.anchorMessageId, { status: item.status, durationMs: item.durationMs, modelCalls: item.modelCalls })
    return map
  }, [timeline])
  const status = detail?.summary.status

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    setShowScrollButton(false)
  }, [detail?.summary.id])

  // 逐字展示会持续改变内容高度（不只是消息事件），用 ResizeObserver 跟随，避免新字停在视口外。
  useEffect(() => {
    const element = scrollRef.current
    const content = contentRef.current
    if (!element || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
      if (fromBottom < 180) element.scrollTop = element.scrollHeight
      if (scrollLockRef.current === null) setShowScrollButton(fromBottom > 240)
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [detail?.summary.id])

  useEffect(() => {
    return () => {
      if (scrollLockRef.current !== null) clearTimeout(scrollLockRef.current)
      if (metaRevealTimerRef.current !== null) clearTimeout(metaRevealTimerRef.current)
    }
  }, [])

  const handleScroll = () => {
    const element = scrollRef.current
    if (!element || scrollLockRef.current !== null) return
    setShowScrollButton(element.scrollHeight - element.scrollTop - element.clientHeight > 240)
  }

  // 平滑滚动期间会连续触发 onScroll；短暂锁住按钮状态，避免点完又闪回来。
  const scrollToBottom = () => {
    const element = scrollRef.current
    if (!element) return
    setShowScrollButton(false)
    if (scrollLockRef.current !== null) clearTimeout(scrollLockRef.current)
    scrollLockRef.current = setTimeout(() => {
      scrollLockRef.current = null
      const current = scrollRef.current
      if (current) setShowScrollButton(current.scrollHeight - current.scrollTop - current.clientHeight > 240)
    }, 450)
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }

  /** 时间线定位：滚到某一轮的用户消息；进入视口后才扫一次光提示落点。 */
  const scrollToTurn = useCallback((messageId: string) => {
    const element = scrollRef.current?.querySelector<HTMLElement>(`[data-agent-message-id="${CSS.escape(messageId)}"]`)
    if (!element) return
    element.scrollIntoView({ behavior: 'smooth', block: 'start' })
    const revealFlash = () => {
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
    const root = scrollRef.current
    if (!root || typeof IntersectionObserver === 'undefined') {
      revealFlash()
      return
    }
    let done = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (done || !entries.some((entry) => entry.isIntersecting)) return
        done = true
        observer.disconnect()
        revealFlash()
      },
      { root, threshold: 0 },
    )
    observer.observe(element)
    // 兜底：目标过高或滚动被夹住时，稍后也给一次反馈。
    window.setTimeout(() => {
      if (done) return
      done = true
      observer.disconnect()
      revealFlash()
    }, 900)
  }, [])

  if (!detail) {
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
        summary: t('localAgent.toolStream.preparing', { chars: String(streamTool.arguments) }),
      }
    : null
  const runActive = status === 'running' || status === 'waiting-approval'

  const blocks: ReactNode[] = []
  // update_plan 只作为输入框上方的计划条展示，不进对话流；计数与工具分组一并排除。
  const visibleMessages = detail.messages.filter((message) => !(message.role === 'tool' && message.tool?.name === 'update_plan'))
  const trailingVisibleId = visibleMessages[visibleMessages.length - 1]?.id
  // 一个用户轮内的助手产出合并成一段：正文前的思考与工具都收进同一折叠。
  const flushSegment = (segment: LocalAgentMessage[], meta: AgentTurnSegmentMeta | null, anchorId: string | null) => {
    if (segment.length === 0) return
    const isTrailing = segment[segment.length - 1].id === trailingVisibleId
    blocks.push(
      <AgentTurnSegment
        key={`turn-${segment[0].id}`}
        messages={segment}
        components={components}
        previewRootRef={scrollRef}
        trailing={isTrailing}
        live={isTrailing && runActive && !approvalPending}
        streamTool={isTrailing ? streamToolInfo : null}
        meta={meta}
        forceMeta={anchorId !== null && anchorId === locatedMessageId}
      />,
    )
  }
  let segment: LocalAgentMessage[] = []
  let segmentMeta: AgentTurnSegmentMeta | null = null
  let segmentAnchorId: string | null = null
  for (const message of visibleMessages) {
    if (message.role === 'user') {
      flushSegment(segment, segmentMeta, segmentAnchorId)
      segment = []
      segmentMeta = turnMetaByAnchor.get(message.id) ?? null
      segmentAnchorId = message.id
      blocks.push(<UserMessage key={message.id} message={message} pending={message.id === pendingMessageId} onEdit={onEditUserMessage} forceMeta={message.id === locatedMessageId} />)
      continue
    }
    if (message.role === 'system') {
      if (!message.content.trim()) continue
      flushSegment(segment, segmentMeta, segmentAnchorId)
      segment = []
      segmentMeta = null
      segmentAnchorId = null
      blocks.push(<CompressDivider key={message.id} message={message} components={components} previewRootRef={scrollRef} />)
      continue
    }
    segment.push(message)
  }
  flushSegment(segment, segmentMeta, segmentAnchorId)

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-6 py-6 [scrollbar-gutter:stable_both-edges]">
        <div ref={contentRef} className="mx-auto flex w-full max-w-[780px] flex-col gap-5">
          {blocks}
          {status === 'failed' && detail.summary.error ? (
            <div className="flex flex-col gap-1.5 rounded-[18px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive)]/10 px-4 py-3">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[color:var(--color-destructive)]">
                <AlertCircle className="h-3.5 w-3.5" strokeWidth={1.8} />
                {t('localAgent.runFailed')}
              </span>
              <p className="whitespace-pre-wrap break-words text-sm leading-6 text-[color:var(--color-foreground)]">{detail.summary.error}</p>
            </div>
          ) : null}
          {!approvalPending && !streamTool && !streamingTail && (status === 'running' || pendingReply) ? (
            <div className="agent-pending-reply flex min-w-0 items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
              <span className="agent-pending-dots flex items-center gap-1" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="agent-pending-label">{t('localAgent.thinking')}</span>
            </div>
          ) : null}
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
