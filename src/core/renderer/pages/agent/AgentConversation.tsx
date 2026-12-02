import { AlertCircle, ArrowDown, BotMessageSquare, ChevronDown, Loader2 } from 'lucide-react'
import { memo, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentImageAttachment, LocalAgentMessage, LocalAgentRunDetail, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { AgentReasoning } from './AgentReasoning'
import { AgentToolCard } from './AgentToolCard'
import { AgentToolRunGroup } from './AgentToolRunGroup'
import { useStreamReveal } from './agent.reveal'
import { rehypeStreamTail, STREAM_TAIL_SETTLE_MS } from './agent.streamTail'

/** 插件数组保持同一引用，避免 settling 阶段触发 Markdown 重新解析、把尾部 span 重新挂载。 */
const STREAM_TAIL_REHYPE_PLUGINS = [rehypeStreamTail]

/** 文本停止增长多久后认定“这一段落写完了”：工具参数生成期间文字不再变化，尾部应收回实色。 */
const STREAM_GROWTH_IDLE_MS = 600

function useStreamGrowth(length: number, active: boolean): boolean {
  const [growing, setGrowing] = useState(active)
  useEffect(() => {
    if (!active) {
      setGrowing(false)
      return
    }
    setGrowing(true)
    const timer = window.setTimeout(() => setGrowing(false), STREAM_GROWTH_IDLE_MS)
    return () => window.clearTimeout(timer)
  }, [active, length])
  return growing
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
}

const AssistantMarkdown = memo(function AssistantMarkdown({ content, components, previewRootRef, streaming }: { content: string; components: ReturnType<typeof createMarkdownComponents>; previewRootRef: RefObject<HTMLDivElement | null>; streaming: boolean }) {
  const [tailPhase, setTailPhase] = useState<'active' | 'settling' | 'off'>(streaming ? 'active' : 'off')

  // 结束后先保留 span 让 CSS 把渐隐平滑收回实色，再卸载；重新开始流式则立即恢复。
  useEffect(() => {
    if (streaming) {
      setTailPhase('active')
      return
    }
    setTailPhase((current) => (current === 'active' ? 'settling' : current))
    const timer = setTimeout(() => setTailPhase('off'), STREAM_TAIL_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [streaming])

  const extraRehypePlugins = tailPhase === 'off' ? undefined : STREAM_TAIL_REHYPE_PLUGINS
  return (
    <article className={`agent-markdown code-markdown-content text-sm leading-7 text-[color:var(--color-foreground)] ${tailPhase === 'settling' ? 'agent-stream-tail-settling' : ''}`}>
      <MarkdownPreviewSurface components={components} content={content} previewRootRef={previewRootRef} extraRehypePlugins={extraRehypePlugins} />
    </article>
  )
})

type AssistantTurnProps = {
  message: LocalAgentMessage
  components: ReturnType<typeof createMarkdownComponents>
  previewRootRef: RefObject<HTMLDivElement | null>
  active: boolean
}

/** 思考与正文各自按“最近是否还在增长”决定要不要显示流式尾巴，工具参数生成期间会收回实色。 */
const AssistantTurn = memo(function AssistantTurn({ message, components, previewRootRef, active }: AssistantTurnProps) {
  const contentGrowing = useStreamGrowth(message.content.length, active && Boolean(message.content.trim()))
  const reasoningGrowing = useStreamGrowth(message.reasoning?.length ?? 0, active && Boolean(message.reasoning?.trim()))
  // 上游可能一次给一大块：按追赶速度逐字显示，仍然保留流式手感。
  const revealedContent = useStreamReveal(message.content, contentGrowing)
  const revealedReasoning = useStreamReveal(message.reasoning ?? '', reasoningGrowing)
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {message.reasoning?.trim() ? <AgentReasoning text={revealedReasoning} streaming={reasoningGrowing} /> : null}
      {message.content.trim() ? <AssistantMarkdown content={revealedContent} components={components} previewRootRef={previewRootRef} streaming={contentGrowing} /> : null}
    </div>
  )
})

/** 已落盘图片按需读回 data URL 展示；乐观回显自带 dataUrl 时直接用，读失败静默（附件可能被清理）。 */
function AttachmentThumb({ attachment }: { attachment: LocalAgentImageAttachment }) {
  const [src, setSrc] = useState<string | null>(attachment.dataUrl ?? null)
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
    <div className="h-24 w-24 overflow-hidden rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40" title={attachment.name}>
      {src ? <img src={src} alt={attachment.name} className="h-full w-full object-cover" draggable={false} /> : null}
    </div>
  )
}

function UserMessage({ message, pending = false }: { message: LocalAgentMessage; pending?: boolean }) {
  return (
    <div className={`flex flex-col items-end gap-1 ${pending ? 'agent-echo-enter' : ''}`}>
      {message.attachments?.length ? (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-2">
          {message.attachments.map((attachment) => (
            <AttachmentThumb key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {message.content.trim() ? <div className="max-w-[78%] rounded-[20px] bg-[color:var(--color-accent)]/55 px-4 py-3 text-sm leading-6 text-[color:var(--color-foreground)] whitespace-pre-wrap break-words">{message.content}</div> : null}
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

export function AgentConversation({ detail, projectPath, approvalPending = false, pendingReply = false, pendingMessageId = null }: AgentConversationProps) {
  const { t } = useI18n()
  const themeMode = useEffectiveTheme()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollLockRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [showScrollButton, setShowScrollButton] = useState(false)
  const components = useMemo(() => createMarkdownComponents({ activeRelativePath: null, enableMarkdownSyntaxHighlight: true, projectPath, themeMode }), [projectPath, themeMode])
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
  let index = 0
  while (index < visibleMessages.length) {
    const message = visibleMessages[index]
    if (message.role === 'tool' && message.tool) {
      const group: LocalAgentMessage[] = []
      while (index < visibleMessages.length && visibleMessages[index].role === 'tool' && visibleMessages[index].tool) {
        group.push(visibleMessages[index])
        index += 1
      }
      const trailing = index >= visibleMessages.length
      blocks.push(<AgentToolRunGroup key={`tools-${group[0].id}`} messages={group} active={trailing && runActive} />)
      continue
    }
    if (message.role === 'system' && message.content.trim()) {
      blocks.push(<CompressDivider key={message.id} message={message} components={components} previewRootRef={scrollRef} />)
    } else if (message.role === 'user') {
      blocks.push(<UserMessage key={message.id} message={message} pending={message.id === pendingMessageId} />)
    } else if (message.role === 'assistant' && (message.content.trim() || message.reasoning?.trim())) {
      const active = status === 'running' && !approvalPending && message.id === trailingMessage?.id
      blocks.push(<AssistantTurn key={message.id} message={message} components={components} previewRootRef={scrollRef} active={active} />)
    }
    index += 1
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div ref={contentRef} className="mx-auto flex w-full max-w-[780px] flex-col gap-5">
          {blocks}
          {streamToolInfo ? (
            <div className="ml-4 border-l border-[color:var(--color-border)] pl-3">
              <AgentToolCard tool={streamToolInfo} flat />
            </div>
          ) : null}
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
