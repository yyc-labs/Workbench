import { AlertCircle, ArrowDown, BotMessageSquare, ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type AgentUiFileAttachment, type AgentUiImagePreview, type AgentUiMessage, AgentUiProvider, type AgentUiServices, type AgentUiToolInfo, AgentUserMessage } from '../../../../../packages/agent-ui/src'
import { isTerminalLocalAgentStatus, parseLocalAgentRunInterruption } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentMessage, LocalAgentRunDetail, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { Collapse } from '../../components/ui/collapse'
import { Tooltip } from '../../components/ui/tooltip'
import { useVirtualRows, VirtualRows } from '../../components/VirtualRows'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { agentThreadKey } from '../../lib/agentThreadKeys'
import { parseProjectFileRefHref } from '../../lib/markdownProjectFileLink'
import { useAppStore } from '../../stores/appStore'
import type { AgentRuntimeRetryState } from '../../stores/appStore.types'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { AgentContextNoteChip } from './AgentContextNoteChip'
import { AgentImageLightbox } from './AgentImageLightbox'
import { AgentStatusIndicator } from './AgentStatusIndicator'
import { AgentSubagentTrace } from './AgentSubagentTrace'
import { AgentTurnChangesCard } from './AgentTurnChangesCard'
import { AgentTurnSegment, type AgentTurnSegmentMeta } from './AgentTurnSegment'
import { type AgentTurnFailure, AgentTurnTimeline, type AgentTurnTimelineItem } from './AgentTurnTimeline'
import { type AgentTurnChangedFile, aggregateTurnChangedFiles } from './agent.turnChanges'
import { formatAgentTurnDuration, isLocalAgentRunActive, isLocalAgentTurnStart } from './agent.ui'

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
  /** 右 rail 折叠时，时间线让开 40px 折叠轨，停在展开按钮左侧。 */
  railCollapsed?: boolean
  /** 用户消息「编辑」：把内容填入输入框（不自动发送）。 */
  onEditUserMessage?: (content: string) => void
  /** 点用户消息里的文件附件：在工作区右栏打开（文件预览 / 文件夹定位）。 */
  onOpenAttachmentFile?: (file: LocalAgentFileAttachment) => void
  /** 点用户消息里的浏览器标签引用：把对应页面切回右栏浏览器（已关的标签按地址重开）。 */
  onOpenContextNote?: (note: LocalAgentContextNote) => void
  /** 外部 Agent 工具卡展开区的写入备份入口（G7）；不传则隐藏。 */
  renderToolBackups?: (tool: AgentUiToolInfo) => ReactNode
}

/**
 * 对话流的一块：稳定 key + 首屏高度估算。
 * 虚拟列表在实测之前只有估算高度，估算离真实太远时打开会话会先落到会话中段，
 * 所以估算按块类型和正文长度给，而不是所有块共用一个常数。
 */
type AgentConversationBlock = { key: string; node: ReactNode; estimate: number }

/** 正文估算用的每行字符数与行高：对齐 780px 内容宽 + text-sm / leading-7 的正文。 */
const BLOCK_ESTIMATE_CHARS_PER_LINE = 52
const BLOCK_ESTIMATE_LINE_HEIGHT = 28
/** 打开会话后贴底稳定期的最长时间（ms）：内容一直在长时也要把贴底还给常规跟随。 */
const BOTTOM_STABILIZE_MAX_MS = 1600
/** 内容高度连续这么多帧不变即认定布局稳定，可以结束稳定期。 */
const BOTTOM_STABILIZE_STABLE_FRAMES = 6

/** 文本按内容宽度换行后的估算行数；空文本算 0 行（工具消息没有正文，不该按一行计）。 */
function estimateTextLines(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  let lines = 0
  for (const line of trimmed.split('\n')) lines += Math.max(1, Math.ceil(line.length / BLOCK_ESTIMATE_CHARS_PER_LINE))
  return lines
}

/** 正文高度估算：行数 × 行高。 */
function estimateTextHeight(text: string): number {
  return estimateTextLines(text) * BLOCK_ESTIMATE_LINE_HEIGHT
}

/**
 * 一轮助手产出的高度估算：工作过程默认收成一行头，正文按长度算。
 * 历史会话里工具卡是收起的，所以只需把长回答算准；估得太小会把首帧落点抬到会话中段。
 */
function estimateTurnSegmentHeight(segment: LocalAgentMessage[]): number {
  const body = segment.reduce((sum, message) => sum + estimateTextHeight(message.content), 0)
  return Math.max(140, Math.min(6000, 72 + body))
}

/** 用户消息气泡的高度估算：气泡内边距 + 正文行数。 */
function estimateUserMessageHeight(content: string): number {
  return Math.max(72, Math.min(1200, 64 + estimateTextHeight(content)))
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

function AgentRetryLine({ retry }: { retry: AgentRuntimeRetryState }) {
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
  renderToolBackups,
}: AgentConversationProps & { detail: LocalAgentRunDetail }) {
  const { t } = useI18n()
  const themeMode = useEffectiveTheme()
  const [imagePreview, setImagePreview] = useState<AgentUiImagePreview | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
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
  /**
   * 我们最后一次写进 scrollTop 的落点。
   * 跟随是逐帧写、工具运行时内容还在不停长高，「高度有没有变」判断不出用户到底滚没滚；
   * 拿当前位置和这个落点比，比它明显靠上就只能是用户自己动手（拖滚动条 / 触控板 / 键盘）。
   */
  const lastWrittenScrollTopRef = useRef(0)
  /**
   * 我们写 scrollTop 那一刻的布局（内容高 + 视口高）。
   * 工具卡落地、工作过程按「已吸附」自动收起都会改这两个值，浏览器随之把 scrollTop 夹到新的最大位置；
   * 位置变小但布局动过，就只能是布局夹取，不能当成用户离开了底部。
   */
  const lastWrittenLayoutRef = useRef({ scrollHeight: 0, clientHeight: 0 })
  /** 上一次 scroll 处理时看到的内容高度：用来区分「用户自己滚」和「内容长高/变矮」。 */
  const lastScrollHeightRef = useRef(0)
  /** 上一次 scroll 处理时的 scrollTop：变小才是用户往上滚。 */
  const lastScrollTopRef = useRef(0)
  /** 上一次跟随检查时的内容高度：用来分辨「长高」和「折叠收起变矮」。 */
  const lastFollowHeightRef = useRef(0)
  /** 触屏拖动时上一帧的手指位置：靠它判断用户是不是在往上翻看。 */
  const touchYRef = useRef<number | null>(null)
  /** 贴底跟随的缓动循环：内容一批批长出来时平滑追上，而不是每一批跳一下。 */
  const followRafRef = useRef<number | null>(null)
  /** 打开会话后的贴底稳定期：行被实测、折叠收起、图片落位期间每帧把视口压在底部。 */
  const stabilizeRafRef = useRef<number | null>(null)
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
  const agentUiServices = useMemo<AgentUiServices>(
    () => ({
      t,
      loadImageDataUrl: (path: string) => window.electronAPI.readLocalImageAsDataUrl(path),
      openImagePreview: (preview) => setImagePreview(preview),
      renderSubagentTrace: (path, active) => <AgentSubagentTrace path={path} active={active} />,
      onOpenShellRail: () => window.dispatchEvent(new CustomEvent('app:open-agent-shell-rail')),
      ...(renderToolBackups ? { renderToolBackups } : {}),
    }),
    [t, renderToolBackups],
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
  const retryKey = detail ? agentThreadKey(detail.summary.projectId, detail.summary.threadId ?? detail.summary.id) : null
  const retryState = useAppStore((s) => (retryKey ? s.agentRuntimeRetryByThread[retryKey] : undefined))

  /** 贴底按钮只在翻转时更新：值没变就不重渲染整段会话。 */
  const applyScrollState = (fromBottom: number) => {
    const next = fromBottom > 240
    setShowScrollButton((current) => (current === next ? current : next))
  }

  /** 记下这次写入的落点与当时的布局：滚动事件靠它分辨「用户的手」和「布局自己把位置夹下去」。 */
  const noteAutoScroll = (element: HTMLElement) => {
    autoScrollTopRef.current = element.scrollTop
    lastWrittenScrollTopRef.current = element.scrollTop
    lastWrittenLayoutRef.current = { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }
  }

  /** 立刻贴底，并记住这次写入，后面的滚动事件不会把它误判成用户在翻看历史。 */
  const stickToBottom = () => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    noteAutoScroll(element)
  }

  /** 用户一动手就停掉逐帧跟随：同一帧内让出 scrollTop，不再和用户的滚动抢。 */
  const cancelFollowLoop = () => {
    if (followRafRef.current === null) return
    window.cancelAnimationFrame(followRafRef.current)
    followRafRef.current = null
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
      if (!element || !stickToBottomRef.current) {
        followRafRef.current = null
        return
      }
      const target = element.scrollHeight - element.clientHeight
      const delta = target - element.scrollTop
      if (Math.abs(delta) <= 0.5) {
        element.scrollTop = target
        noteAutoScroll(element)
        followRafRef.current = null
        return
      }
      element.scrollTop = element.scrollTop + delta * 0.28
      noteAutoScroll(element)
      followRafRef.current = window.requestAnimationFrame(step)
    }
    followRafRef.current = window.requestAnimationFrame(step)
  }

  /** 停掉贴底稳定期（用户动手、切会话、卸载时都要停）。 */
  const stopStabilize = () => {
    if (stabilizeRafRef.current === null) return
    window.cancelAnimationFrame(stabilizeRafRef.current)
    stabilizeRafRef.current = null
  }

  /** 用户真的动手了：立刻让出跟随，保留当前阅读位置。 */
  const releaseFollow = () => {
    stopStabilize()
    cancelFollowLoop()
    autoScrollTopRef.current = null
    setFollowBottom(false)
  }

  /**
   * 打开会话后的贴底稳定期。
   * 首帧的 scrollHeight 只有虚拟列表的估算高度，行被实测、工作过程自动收起、图片落位都会改总高；
   * 只在挂载时写一次 scrollTop 会先停在会话中段，再被缓动一路拖下去，看起来就是「打开位置很怪」。
   * 这里逐帧把视口压在底部，直到内容高度连续若干帧不变才放开，交给常规的缓动跟随。
   * 期间用户任何输入（滚轮 / 拖滚动条 / 键盘）都会关掉跟随意图，稳定期随之结束。
   */
  const startStabilize = () => {
    stopStabilize()
    cancelFollowLoop()
    const startedAt = performance.now()
    let lastHeight = -1
    let stableFrames = 0
    const step = () => {
      stabilizeRafRef.current = null
      const element = scrollRef.current
      if (!element || !stickToBottomRef.current) return
      const target = element.scrollHeight - element.clientHeight
      if (Math.abs(element.scrollTop - target) > 0.5) {
        element.scrollTop = target
        noteAutoScroll(element)
      }
      const height = element.scrollHeight
      if (Math.abs(height - lastHeight) <= 1) stableFrames += 1
      else {
        lastHeight = height
        stableFrames = 0
      }
      const settled = stableFrames >= BOTTOM_STABILIZE_STABLE_FRAMES && Math.abs(element.scrollTop - target) <= 1
      if (settled || performance.now() - startedAt >= BOTTOM_STABILIZE_MAX_MS) {
        // 落点与高度记成「我们自己写的」：之后的高度变化不会被误判成用户离开底部。
        lastScrollHeightRef.current = height
        lastScrollTopRef.current = element.scrollTop
        lastWrittenScrollTopRef.current = element.scrollTop
        return
      }
      stabilizeRafRef.current = window.requestAnimationFrame(step)
    }
    stabilizeRafRef.current = window.requestAnimationFrame(step)
  }

  useEffect(() => {
    // 切换会话或开始新一轮时定位到最新，并重新进入跟随状态。
    stickToBottomRef.current = true
    // force 一次：页面上的初始状态是「未知」，挂载后要立刻显示成已吸附。
    publishPinnedToBottom(true, true)
    stickToBottom()
    // 首次落点只是估算底部：稳定期里持续校准，实测/收起带来的高度变化不会再把它顶到半路。
    startStabilize()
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
        // 稳定期自己每帧压到底部：这里再插一脚只会和它抢同一个 scrollTop。
        if (stabilizeRafRef.current !== null) return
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
        // 跟随时不亮「回到最新」按钮：它本来就在底部，亮一下再灭只会闪。
        if (!stickToBottomRef.current) applyScrollState(element.scrollHeight - element.scrollTop - element.clientHeight)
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
    // 新消息落下后末尾布局还要重排一次（回显气泡换成真实消息、本轮产出开始长），同样先稳定在底部。
    startStabilize()
  }, [lastUserMessageId])

  useEffect(() => {
    return () => {
      if (metaRevealTimerRef.current !== null) clearTimeout(metaRevealTimerRef.current)
      if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current)
      if (followFrameRef.current !== null) window.cancelAnimationFrame(followFrameRef.current)
      if (followRafRef.current !== null) window.cancelAnimationFrame(followRafRef.current)
      if (stabilizeRafRef.current !== null) window.cancelAnimationFrame(stabilizeRafRef.current)
    }
  }, [])

  const handleScroll = () => {
    const viewport = scrollRef.current
    if (!viewport) return
    // 稳定期里 scrollTop 只由稳定循环写：行高实测造成的夹取不算用户在翻看历史。
    if (stabilizeRafRef.current !== null) return
    // 先同步判一次「用户自己往上滚」，不能等下一帧：跟随循环是逐帧写 scrollTop 的，
    // 到下一帧读到的只会是它刚写回去的底部位置。工具运行中内容还在长高时更是如此——
    // 高度一直在变，下面那套「高度没变才算用户的手」永远走不到，于是拖滚动条怎么滚都被吸回去。
    // 判据：当前位置比我们写过的落点靠上（哪怕只有半像素，慢慢拖滚动条也算），并且还留着离底距离
    // （内容变矮被夹取时落点正好贴底，不会在这里被误判成用户在滚）。
    if (stickToBottomRef.current && viewport.scrollTop < lastWrittenScrollTopRef.current - 0.5) {
      const fromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
      if (fromBottom > 8) {
        const written = lastWrittenLayoutRef.current
        const layoutChanged = Math.abs(viewport.scrollHeight - written.scrollHeight) > 0.5 || Math.abs(viewport.clientHeight - written.clientHeight) > 0.5
        if (layoutChanged) {
          // 写完之后布局自己动过（工具卡落地、工作过程按「已吸附」自动收起、底部区域长高）：
          // 位置是被浏览器夹下去的，不是用户的手。此时解除吸附就再也跟不回来，继续贴底。
          startFollowLoop()
          return
        }
        cancelFollowLoop()
        autoScrollTopRef.current = null
        setFollowBottom(false)
        applyScrollState(fromBottom)
      }
    }
    if (scrollFrameRef.current !== null) return
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      const element = scrollRef.current
      if (!element) return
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
      if (!heightChanged) setFollowBottom(movedUp && fromBottom > 8 ? false : fromBottom < 48)
      applyScrollState(fromBottom)
    })
  }

  /**
   * 「回到最新」/ 重新吸附：不用浏览器平滑滚动。
   * 平滑滚动是个独立的写者：它带着一个旧落点自己动画，途中长出来的工具卡会把它顶偏，
   * 动画结束后还可能把位置拉回旧底部——看起来就是「点了吸附又被顶上去，然后不吸附了」。
   * 统一交给逐帧缓动后只有一个写者，且每帧重算目标，长高的内容也能被一起追上。
   */
  const scrollToBottom = () => {
    if (!scrollRef.current) return
    setShowScrollButton(false)
    // 点「回到最新」就是明确要求贴底：先落意图，缓动循环会把它带到底部。
    setFollowBottom(true)
    // 手动回到底部就走缓动，不需要再叠一层稳定期（两个循环会抢同一帧的 scrollTop）。
    stopStabilize()
    startFollowLoop()
  }

  // 吸底锁的反向控制：每次渲染刷新控制器，点锁时用到的就是最新的滚动状态。
  useEffect(() => {
    if (!followControllerRef) return
    followControllerRef.current = {
      setPinnedToBottom: (pinned) => {
        // 重新吸附复用「回到最新」的缓动跟随与落点校准。
        if (pinned) {
          scrollToBottom()
          return
        }
        // 解锁只改意图、不动阅读位置；顺手停掉可能在跑的贴底缓动与稳定期。
        releaseFollow()
      },
    }
    return () => {
      followControllerRef.current = null
    }
  })

  /** 时间线定位：滚到某一轮的用户消息；进入视口后才扫一次光提示落点。 */
  const scrollToTurn = useCallback((messageId: string) => {
    // 虚拟列表里目标行可能还没挂载：先按 index 滚过去，再逐帧等它出现。
    stopStabilize()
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

  const blocks: AgentConversationBlock[] = []
  // update_plan 只作为输入框上方的计划条展示，不进对话流；计数与工具分组一并排除。
  const visibleMessages = detail.messages
    .filter((message) => !(message.role === 'tool' && message.tool?.name === 'update_plan'))
    .map((message) => ((failedMessageIds.has(message.id) || (!timeline?.length && status === 'failed')) && message.tool && (message.tool.status === 'running' || message.tool.status === 'waiting-approval') ? { ...message, tool: { ...message.tool, status: 'interrupted' as const } } : message))
  const trailingVisibleId = visibleMessages[visibleMessages.length - 1]?.id
  // 系统提示后紧跟的是什么，决定它是不是轮末：后面还有这一轮的产出（正文/工具）→ 一轮中间，
  // 耗时留给后面的段落；后面是下一个用户消息或已到末尾 → 这一轮在这里结束。
  const systemEndsTurn = new Map<string, boolean>()
  // 倒序一遍即可：从右侧记录最近一条非系统消息的角色，系统提示直接读它，避免每条都回扫 O(n²)。
  let nextNonSystemRole: LocalAgentMessage['role'] | null = null
  for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
    const message = visibleMessages[index]
    if (message.role === 'system') {
      systemEndsTurn.set(message.id, nextNonSystemRole === null || nextNonSystemRole === 'user')
      continue
    }
    nextNonSystemRole = message.role
  }
  // 一轮只出一张失败卡：轮末与循环收尾都会尝试渲染，用 Set 去重。
  const renderedFailureAnchors = new Set<string>()
  // 改动卡片同理：系统提示切断的多段会在同一轮重复收尾，同一轮只挂一次。
  const renderedChangeAnchors = new Set<string>()
  const renderTurnFailure = (anchorId: string | null): AgentConversationBlock | null => {
    if (!anchorId || renderedFailureAnchors.has(anchorId)) return null
    const hit = turnFailureByAnchor.get(anchorId)
    if (!hit) return null
    renderedFailureAnchors.add(anchorId)
    return { key: `failure-${anchorId}`, estimate: 160, node: <TurnFailureBlock failure={hit.failure} durationMs={hit.durationMs} /> }
  }
  /** 该轮跑完后列出它改过的文件（整轮只出一张大卡片）；没有改动就没有这块。 */
  const renderTurnChanges = (anchorId: string | null): AgentConversationBlock | null => {
    if (!anchorId || renderedChangeAnchors.has(anchorId)) return null
    const files = turnChangesByAnchor.get(anchorId)
    if (!files || files.length === 0) return null
    renderedChangeAnchors.add(anchorId)
    return { key: `changes-${anchorId}`, estimate: 132, node: <AgentTurnChangesCard files={files} onOpen={onOpenChangesOverview} expanded={changesOverviewOpen} /> }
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
      blocks.push({
        key: `turn-${segment[0].id}`,
        estimate: estimateTurnSegmentHeight(segment),
        node: (
          <AgentTurnSegment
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
          />
        ),
      })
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
      blocks.push({
        key: message.id,
        estimate: estimateUserMessageHeight(message.content),
        node: (
          <AgentUserMessage
            message={message as unknown as AgentUiMessage}
            pending={message.id === pendingMessageId}
            onEdit={onEditUserMessage}
            onOpenAttachmentFile={onOpenAttachmentFile as ((file: AgentUiFileAttachment) => void) | undefined}
            renderContextNotes={(item) => (item.contextNotes?.length ? item.contextNotes.map((note) => <AgentContextNoteChip key={note.id} note={note as unknown as LocalAgentContextNote} onOpen={onOpenContextNote} />) : null)}
            forceMeta={message.id === locatedMessageId}
          />
        ),
      })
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
      blocks.push({ key: message.id, estimate: 112, node: <CompressDivider message={message} components={components} previewRootRef={scrollRef} /> })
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
    getItemKey: (block) => block.key,
    // 首屏按块类型与正文长度估算：估算离真实太远时，打开会话会先落在会话中段再被拖下去。
    estimateSize: (block) => block.estimate,
    gap: 20,
    // 滚动由这里的跟随/锚定统一写：关掉虚拟器自带的行高变化补偿，
    // 否则折叠收起的那几帧两个写者抢 scrollTop，正文就会跳。
    adjustScrollOnItemResize: false,
  })
  virtualizerRef.current = virtualRows.virtualizer
  blockIndexOfMessageRef.current = (messageId) => blocks.findIndex((block) => block.key === messageId)

  return (
    <AgentUiProvider services={agentUiServices}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          onPointerDown={(event) => {
            const element = scrollRef.current
            if (!element) return
            // 点在右侧滚动条槽里 = 抓住了滚动条：立刻让出跟随。
            // 只靠「位置比我们写过的落点靠上」得等拖动真的产生位移才生效，
            // 按住滑块或点在轨道上的那一瞬仍会被逐帧跟随拽走，手感就是“被吸着”。
            if (event.clientX - element.getBoundingClientRect().left < element.clientWidth) return
            if (element.scrollHeight - element.clientHeight < 8) return
            releaseFollow()
          }}
          onWheel={(event) => {
            // 用户向上滚就是主动离开底部：立刻生效，否则流式输出的下一次跟随会把他顶回底部。
            // 内容不满一屏时（scrollTop 已经是 0）滚轮不会移动，这时不该退出跟随。
            if (event.deltaY >= 0 || (scrollRef.current?.scrollTop ?? 0) <= 0) return
            releaseFollow()
          }}
          onKeyDown={(event) => {
            // 键盘上翻同理：缓动跟随每帧写 scrollTop，等 scroll 事件送到时位置已经被写回底部了。
            if (event.key !== 'ArrowUp' && event.key !== 'PageUp' && event.key !== 'Home') return
            if ((scrollRef.current?.scrollTop ?? 0) <= 0) return
            releaseFollow()
          }}
          onTouchStart={(event) => {
            touchYRef.current = event.touches[0]?.clientY ?? null
          }}
          onTouchMove={(event) => {
            // 触屏没有滚轮/滚动条可抓：手指往下拖就是主动往上翻看。
            // 布局自己把位置夹下去不再解除吸附后，这条得自己认，否则触屏在流式期间翻不上去。
            const y = event.touches[0]?.clientY ?? null
            const previous = touchYRef.current
            touchYRef.current = y
            if (y === null || previous === null || y - previous <= 0) return
            if ((scrollRef.current?.scrollTop ?? 0) <= 0) return
            releaseFollow()
          }}
          onTouchEnd={() => {
            touchYRef.current = null
          }}
          className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto px-6 py-6 [overflow-anchor:none] [overscroll-behavior:contain] [scrollbar-gutter:stable_both-edges]"
        >
          {/* 只留最外层这一条滚动条：会话内容里所有子滚动区（工具卡、思考块、代码块、表格、折叠内的独立滚动）
              都跟着流式输出实时变高，再给它们画滚动条就只剩闪烁。滚轮/触控板照旧能滚。 */}
          <div ref={contentRef} className="agent-silent-scroll mx-auto w-full max-w-[780px]">
            <VirtualRows state={virtualRows} renderItem={(block) => block.node} />
            {status === 'failed' && !latestFailureInline && detail.summary.error ? (
              <div className="mt-5">
                <TurnFailureBlock
                  failure={{ status: 'failed', error: detail.summary.error, errorCode: detail.summary.errorCode, retryAttempts: detail.summary.retryAttempts, step: detail.summary.step, changeCount: detail.summary.changeCount }}
                  durationMs={detail.summary.endedAt ? Math.max(0, detail.summary.endedAt - detail.summary.startedAt) : null}
                />
              </div>
            ) : null}
          </div>
        </div>
        {/* 运行状态常驻在输入框上方：固定在滚动区外，翻看历史或正文流式增长时都不会被卷走。 */}
        <div className="shrink-0 px-6">
          <div className="mx-auto flex h-7 w-full max-w-[780px] min-w-0 items-center">
            {retryState && status === 'running' ? (
              <AgentRetryLine retry={retryState} />
            ) : !approvalPending && (runActive || pendingReply) ? (
              <div className="agent-pending-reply flex min-w-0 items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
                <AgentStatusIndicator status="running" className="ml-1" />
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
        <AgentImageLightbox preview={imagePreview} onClose={() => setImagePreview(null)} />
      </div>
    </AgentUiProvider>
  )
}
