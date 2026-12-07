import { Check, CheckCircle2, ChevronDown, Copy, Loader2 } from 'lucide-react'
import { memo, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentMessage, LocalAgentRunStatus, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useVirtualRows, VirtualRows } from '../../components/VirtualRows'
import { useI18n } from '../../i18n'
import type { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { AgentReasoning } from './AgentReasoning'
import { AgentToolCard } from './AgentToolCard'
import { AgentToolGroupHeader } from './AgentToolRunGroup'
import { useStreamReveal } from './agent.reveal'
import { rehypeStreamTail, STREAM_TAIL_SETTLE_MS } from './agent.streamTail'
import { formatAgentMessageTime, formatAgentTurnDuration, localAgentStatusLabelKey } from './agent.ui'
import { useAgentBodyFileLinkMarkdown } from './useAgentBodyFileLinks'

/** 插件数组保持同一引用，避免 settling 阶段触发 Markdown 重新解析、把尾部 span 重新挂载。 */
const STREAM_TAIL_REHYPE_PLUGINS = [rehypeStreamTail]

/** 文本停止增长多久后认定“这一段落写完了”：工具参数生成期间文字不再变化，尾部应收回实色。 */
const STREAM_GROWTH_IDLE_MS = 600

/** 工作过程折叠的自动收起延迟：鼠标移出这一块后再等这么久才收，与思考块保持一致。 */
const AUTO_COLLAPSE_DELAY_MS = 600

type MarkdownComponents = ReturnType<typeof createMarkdownComponents>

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

const AssistantMarkdown = memo(function AssistantMarkdown({ content, components, projectPath, previewRootRef, streaming }: { content: string; components: MarkdownComponents; projectPath: string; previewRootRef: RefObject<HTMLDivElement | null>; streaming: boolean }) {
  // 正文里的项目相对路径（`path:行号`）校验存在后变为可点内联引用，点击在右 rail 工作区打开。
  const linkedContent = useAgentBodyFileLinkMarkdown(projectPath, content)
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
      <MarkdownPreviewSurface components={components} content={linkedContent} previewRootRef={previewRootRef} extraRehypePlugins={extraRehypePlugins} />
    </article>
  )
})

type FoldEntry = { kind: 'reasoning'; key: string; text: string; streaming?: boolean } | { kind: 'tools'; key: string; messages: LocalAgentMessage[] }

/** 一个用户轮的助手产出按消息顺序切块：工作过程（思考 + 工具）折叠，正文直接渲染。 */
type SegmentBlock = { kind: 'fold'; key: string; entries: FoldEntry[] } | { kind: 'content'; key: string; message: LocalAgentMessage }

type AgentWorkFoldProps = {
  entries: FoldEntry[]
  /** 这段工作过程仍在产出：头部显示进行中，不自动收起。 */
  working: boolean
  /** 这是该轮末尾且运行仍活跃：工具组先不折叠，等下一步。 */
  active: boolean
  /** 尾段正在生成参数的工具预览卡。 */
  streamTool: LocalAgentToolInfo | null
  /** 对话是否贴底：只有贴底时才允许工作过程自动收起，否则会把正在翻看的内容抽走。 */
  pinnedToBottom: boolean
}

/** 折叠内部的行：思考 / 工具组头 / 单张工具卡（组内卡片是虚拟行，不再由组整体挂载）。 */
type FoldRow = { kind: 'reasoning'; key: string; text: string; streaming: boolean } | { kind: 'group'; key: string; groupKey: string; tools: LocalAgentToolInfo[]; open: boolean } | { kind: 'tool'; key: string; tool: LocalAgentToolInfo; at: number }

/** 一段工作过程：只装思考与工具调用；正文出现在两段折叠之间。 */
function AgentWorkFold({ entries, working, active, streamTool, pinnedToBottom }: AgentWorkFoldProps) {
  const { t } = useI18n()
  const tools = entries.flatMap((entry) => (entry.kind === 'tools' ? entry.messages.flatMap((message) => (message.tool ? [message.tool] : [])) : []))
  const runningTools = tools.filter((tool) => tool.status === 'running' || tool.status === 'waiting-approval')
  const reasoningChars = entries.reduce((sum, entry) => sum + (entry.kind === 'reasoning' ? entry.text.length : 0), 0)
  const reasoningStreaming = entries.some((entry) => entry.kind === 'reasoning' && entry.streaming)

  const [open, setOpen] = useState(working)
  // 只记“用户手动收起”：收起后不再自动展开；用户再展开则恢复默认开合逻辑。
  const userCollapsedRef = useRef(false)
  // 指针还停在这一块里 = 用户正在这里看/翻，先不收；移出去之后才开始计时。
  const [hovering, setHovering] = useState(false)
  // 滚动跟随：foldStickToBottomRef = 还想跟着最新产出。
  const foldScrollRef = useRef<HTMLDivElement | null>(null)
  const foldStickToBottomRef = useRef(true)
  /** 上一次 scroll 处理时的内容高度：用来区分「用户拖滚动条」和「内容刚落地的几帧」。 */
  const lastFoldScrollHeightRef = useRef(0)
  useEffect(() => {
    if (userCollapsedRef.current) return
    if (working) {
      setOpen(true)
      return
    }
    // 用户没贴底（正往上翻看正文）时不收：整块从几百像素缩成一行会把阅读位置直接抽走。
    // 他回到贴底后这个 effect 会再跑一次，那时才按原延迟收起。
    if (!pinnedToBottom) return
    // 鼠标还在这一块里（正在看内容或拖它自己的滚动条）：等他移出去再重新计时收起。
    if (hovering) return
    const timer = setTimeout(() => setOpen(false), AUTO_COLLAPSE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [working, pinnedToBottom, hovering])

  // 新一段工作开始：重新进入跟随，上一轮翻到一半的位置不再锁住下一段。
  useEffect(() => {
    if (working) foldStickToBottomRef.current = true
  }, [working])

  // 跟随写在这里（每次渲染后校准一次）：一批工具卡同时落地时，内容要分好几帧才被实测完，
  // 只靠 resize 观察会漏掉后面几拍，位置就停在半路。
  useEffect(() => {
    const element = foldScrollRef.current
    if (!element || !open || !working || !foldStickToBottomRef.current) return
    element.scrollTop = element.scrollHeight
  })
  // 用户主动上滚必须同步解除：等 scroll 事件送到时，下一帧渲染已经把位置写回底部了。
  useEffect(() => {
    const element = foldScrollRef.current
    if (!element || !open) return
    const release = () => {
      foldStickToBottomRef.current = false
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) release()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home') release()
    }
    element.addEventListener('wheel', onWheel, { passive: true })
    element.addEventListener('touchmove', release, { passive: true })
    element.addEventListener('keydown', onKeyDown)
    return () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('touchmove', release)
      element.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const runningLabel =
    runningTools.length > 0
      ? t('localAgent.toolGroup.current', { tools: runningTools.map((tool) => t(`localAgent.tools.${tool.name}.title`)).join(' · ') })
      : streamTool
        ? // 参数还在生成：工具还没落地，但已经知道是哪一个，先说清楚。
          t('localAgent.toolGroup.current', { tools: t(`localAgent.tools.${streamTool.name}.title`) })
        : reasoningStreaming
          ? t('localAgent.reasoning.active')
          : t('localAgent.workLog.active')
  const lastEntryIndex = entries.length - 1

  // 组开合：用户点过就以用户为准；否则「有运行中的工具」或「末尾活跃组」默认展开，历史组默认收起。
  const [groupOpenMap, setGroupOpenMap] = useState<Record<string, boolean>>({})
  // 组内是虚拟行，没法逐行做高度动画：点开/收起之后拿实测高度给整块补一次过渡。
  const clickBoxHeightRef = useRef<number | null>(null)
  const boxAnimTimerRef = useRef<number | null>(null)
  const toggleGroup = (groupKey: string, open: boolean) => {
    const box = foldScrollRef.current
    clickBoxHeightRef.current = box ? box.offsetHeight : null
    setGroupOpenMap((current) => ({ ...current, [groupKey]: !open }))
  }
  // 每次渲染后校准（高度在哪一帧变渲染期不知道）：只有「点组头」才做整块高度过渡。
  // 注意：流式长高、思考块/工具卡自己收起都会改变这块的高度，那些情况下绝不能给盒子写内联高度，
  // 否则内联高度与内部动画叠加，过渡结束后清掉内联值时盒子会“啪”一下跳到位（只影响折叠区下面的正文）。
  useEffect(() => {
    const box = foldScrollRef.current
    if (!box || !open) return
    const clicked = clickBoxHeightRef.current
    clickBoxHeightRef.current = null
    const to = box.offsetHeight
    const animating = boxAnimTimerRef.current !== null
    if (clicked === null || animating) return
    const from = clicked
    if (from <= 0 || Math.abs(to - from) < 4) return
    box.style.transition = 'none'
    box.style.height = `${from}px`
    // 先落地起始高度，再切目标高度，过渡才有起点。
    void box.offsetHeight
    box.style.transition = 'height 220ms ease-out'
    box.style.height = `${to}px`
    boxAnimTimerRef.current = window.setTimeout(() => {
      boxAnimTimerRef.current = null
      box.style.transition = ''
      box.style.height = ''
    }, 240)
  })

  // 行模型：思考各占一行；工具组只出一行组头，组内每张卡各自一行（虚拟滚动的最小单位）。
  const rows = useMemo<FoldRow[]>(() => {
    const out: FoldRow[] = []
    entries.forEach((entry, index) => {
      if (entry.kind === 'reasoning') {
        out.push({ kind: 'reasoning', key: entry.key, text: entry.text, streaming: entry.streaming ?? false })
        return
      }
      const groupTools = entry.messages.flatMap((message) => (message.tool ? [message.tool] : []))
      const groupRunning = groupTools.some((tool) => tool.status === 'running' || tool.status === 'waiting-approval')
      const isActiveGroup = active && index === lastEntryIndex
      const groupOpen = groupOpenMap[entry.key] ?? (groupRunning || isActiveGroup)
      out.push({ kind: 'group', key: `${entry.key}-header`, groupKey: entry.key, tools: groupTools, open: groupOpen })
      if (!groupOpen) return
      for (const message of entry.messages) {
        if (!message.tool) continue
        out.push({ kind: 'tool', key: message.id, tool: message.tool, at: message.at })
      }
    })
    // 正在生成参数的工具预览卡属于末尾工作过程。
    if (streamTool) out.push({ kind: 'tool', key: `stream-${streamTool.callId}`, tool: streamTool, at: 0 })
    return out
  }, [entries, groupOpenMap, active, lastEntryIndex, streamTool])

  const virtualRows = useVirtualRows({
    scrollRef: foldScrollRef,
    items: rows,
    getItemKey: (row) => row.key,
    estimateSize: () => 48,
    gap: 8,
  })

  const renderFoldRow = (row: FoldRow) => {
    if (row.kind === 'reasoning') return <AgentReasoning text={row.text} streaming={row.streaming} />
    if (row.kind === 'group') return <AgentToolGroupHeader tools={row.tools} open={row.open} onToggle={() => toggleGroup(row.groupKey, row.open)} />
    return <AgentToolCard tool={row.tool} startedAt={row.at || undefined} flat />
  }

  return (
    <div onPointerEnter={() => setHovering(true)} onPointerLeave={() => setHovering(false)}>
      <button
        type="button"
        className={`relative -ml-2.5 inline-flex max-w-full items-center gap-2 rounded-full px-2.5 py-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]/60 ${working ? 'agent-run-sweep overflow-hidden' : ''}`}
        onClick={() => {
          const next = !open
          userCollapsedRef.current = !next
          setOpen(next)
        }}
        aria-expanded={open}
      >
        {working ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-primary)]" strokeWidth={2} /> : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-success)]" strokeWidth={1.8} />}
        <span className="min-w-0 max-w-[520px] truncate text-xs font-medium text-[color:var(--color-foreground)]">{working ? runningLabel : t('localAgent.workLog.title')}</span>
        {tools.length > 0 ? <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.workLog.tools', { count: String(tools.length) })}</span> : null}
        {reasoningChars > 0 ? <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.reasoning.chars', { count: String(reasoningChars) })}</span> : null}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
      </button>
      {/* 收起用 grid-rows 过渡（不再直接卸载）：组内是虚拟列表，常驻的只有视口附近几行，
          代价可控；直接卸载会让整块「啪」一下消失，对话高度瞬间被抽走。 */}
      <div
        className={`grid ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
        style={{
          transitionProperty: 'grid-template-rows, opacity',
          transitionTimingFunction: 'ease-out',
          // 收起像被摘要吸收：内容先淡出（140ms），再收高度（450ms）；展开反过来，先长开再淡入。
          transitionDuration: open ? '300ms, 260ms' : '450ms, 140ms',
          transitionDelay: open ? '0ms, 120ms' : '40ms, 0ms',
        }}
      >
        <div className="min-h-0 overflow-hidden">
          <div
            ref={foldScrollRef}
            onScroll={() => {
              const element = foldScrollRef.current
              if (!element) return
              const distance = element.scrollHeight - element.scrollTop - element.clientHeight
              const heightChanged = element.scrollHeight !== lastFoldScrollHeightRef.current
              lastFoldScrollHeightRef.current = element.scrollHeight
              // 滚回底部就恢复跟随。
              if (distance < 48) {
                foldStickToBottomRef.current = true
                return
              }
              // 内容高度没变却离开了底部 = 用户自己拖的滚动条；高度在变则多半是刚长出来的内容还没跟上，
              // 交给渲染后的校准，不能据此把跟随关掉。
              if (!heightChanged) foldStickToBottomRef.current = false
            }}
            className="scrollbar-quiet ml-1.5 mt-1.5 max-h-[min(48vh,420px)] overflow-x-hidden overflow-y-auto border-l border-[color:var(--color-border)] pl-3 [scrollbar-gutter:stable]"
          >
            <VirtualRows state={virtualRows} renderItem={renderFoldRow} />
          </div>
        </div>
      </div>
    </div>
  )
}

/** 助手元信息卡的数据：状态 / 耗时 / 模型调用次数，来自该轮 run summary。 */
export type AgentTurnSegmentMeta = {
  status: LocalAgentRunStatus
  durationMs: number | null
  modelCalls: number
}

type AgentTurnSegmentProps = {
  messages: LocalAgentMessage[]
  components: MarkdownComponents
  /** 正文内联文件引用需要在项目内校验存在性。 */
  projectPath: string
  previewRootRef: RefObject<HTMLDivElement | null>
  /** 这段消息仍处于运行末尾：之后可能继续追加工具与正文。 */
  trailing: boolean
  /** 运行进行中（且没有审批占位）：尾段上的流式反馈需要保持活跃。 */
  live: boolean
  /** 尾段正在生成参数的工具预览卡。 */
  streamTool: LocalAgentToolInfo | null
  /** 对话是否贴底：决定工作过程跑完后能不能自动收起（不传按贴底处理）。 */
  pinnedToBottom?: boolean
  /** 该轮 run 的统计；悬停时间查看。 */
  meta?: AgentTurnSegmentMeta | null
  /** 该段属于仍在进行的 run：元信息（时间/复制/统计）等结束后再显示。 */
  running?: boolean
  /** 这一段自己的耗时（毫秒）：相邻段落按消息时间戳切分，最后一块补到轮末；缺失时回落到整轮总耗时。 */
  segmentDurationMs?: number | null
  /** 这一轮被切成多段时的最后一块：额外标一次整轮总耗时。 */
  showTurnTotal?: boolean
  /** 时间线定位落地时强制露出元信息（平时只有最新段常驻、其余 hover）。 */
  forceMeta?: boolean
}

/**
 * 一个用户轮的助手产出：思考和工具调用按「工作过程」分段折叠，
 * 正文（含中间说明）直接渲染在折叠之间；只有思考与工具进折叠。
 */
export const AgentTurnSegment = memo(function AgentTurnSegment({ messages, components, projectPath, previewRootRef, trailing, live, streamTool, pinnedToBottom = true, meta = null, running = false, segmentDurationMs = null, showTurnTotal = false, forceMeta = false }: AgentTurnSegmentProps) {
  const { t } = useI18n()
  const lastMessage = messages[messages.length - 1]
  const finalAssistant = lastMessage?.role === 'assistant' ? lastMessage : null
  const bodyContent = finalAssistant?.content.trim() ? finalAssistant.content : ''
  // 有正文时，这条消息的思考算“正文之前的产出”，一起进折叠；没有正文时思考就是这一轮的答复，单独展示。
  const bodyReasoning = bodyContent && finalAssistant?.reasoning?.trim() ? finalAssistant.reasoning : ''
  const outsideReasoning = finalAssistant && !bodyContent && finalAssistant.reasoning?.trim() ? finalAssistant.reasoning : ''

  const active = trailing && live
  const bodyGrowing = useStreamGrowth(bodyContent.length, active && Boolean(bodyContent))
  const revealedBody = useStreamReveal(bodyContent, bodyGrowing)
  const reasoningGrowing = useStreamGrowth(outsideReasoning.length, active && Boolean(outsideReasoning))
  const revealedReasoning = useStreamReveal(outsideReasoning, reasoningGrowing)

  const tools = messages.flatMap((message) => (message.tool ? [message.tool] : []))
  const runningTools = tools.filter((tool) => tool.status === 'running' || tool.status === 'waiting-approval')
  // 还在产出（跑工具/生成参数/等待下一步）时不折；正文一开始输出就按“工作结束”处理。
  const working = runningTools.length > 0 || Boolean(streamTool) || (active && !bodyContent)
  // 模型未结束且还没有正文时，思考也属于工作过程：收进折叠，随折叠开合。
  const liveReasoning = working && outsideReasoning ? outsideReasoning : ''

  // 助手消息元信息：最新一条常驻，历史消息悬浮显示（只有时间 + 复制）。
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  const copyBody = () => {
    void navigator.clipboard
      .writeText(bodyContent)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }
  const metaAt = finalAssistant?.at ?? lastMessage?.at ?? null
  const formatDuration = (ms: number | null): string => (ms === null ? '—' : formatAgentTurnDuration(ms, t))
  // 元信息行上的耗时按「块」算：这一段从上一段结束到这一段结束（最后一块到轮末）。
  // 失败轮次由失败卡自己的「耗时」负责，避免同一数字出现两次。
  const segmentMs = meta && meta.status !== 'failed' ? (segmentDurationMs ?? meta.durationMs) : null
  const metaSegmentDuration = segmentMs !== null ? formatAgentTurnDuration(segmentMs, t) : null
  // 一轮被切成多块时，最后一块额外标一次整轮总耗时：各块相加就是它，但单看一块会被误读。
  const metaTurnDuration = showTurnTotal && meta && meta.status !== 'failed' && meta.durationMs !== null ? formatAgentTurnDuration(meta.durationMs, t) : null
  const metaTime =
    metaAt !== null || metaSegmentDuration ? (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {metaAt !== null ? <span className="cursor-default text-[12px] tabular-nums">{formatAgentMessageTime(metaAt)}</span> : null}
        {metaSegmentDuration ? <span className="tabular-nums">{t('localAgent.messageMeta.durationLabel', { duration: metaSegmentDuration })}</span> : null}
        {metaTurnDuration ? <span className="tabular-nums">{t('localAgent.messageMeta.turnTotalLabel', { duration: metaTurnDuration })}</span> : null}
      </span>
    ) : null

  // 工作过程只装思考与工具调用；正文（含中间说明）从折叠里断开，直接渲染。
  const blocks: SegmentBlock[] = []
  // 末尾仍是折叠就续写，否则新起一段工作过程；正文块天然把前后两段折叠隔开。
  const appendFoldEntry = (entry: FoldEntry) => {
    const tail = blocks[blocks.length - 1]
    if (tail && tail.kind === 'fold') {
      tail.entries.push(entry)
      return
    }
    blocks.push({ kind: 'fold', key: `fold-${entry.key}`, entries: [entry] })
  }
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!message.tool) continue
      const tail = blocks[blocks.length - 1]
      const lastEntry = tail?.kind === 'fold' ? tail.entries[tail.entries.length - 1] : undefined
      if (lastEntry?.kind === 'tools') {
        lastEntry.messages.push(message)
        continue
      }
      appendFoldEntry({ kind: 'tools', key: `tools-${message.id}`, messages: [message] })
      continue
    }
    if (message.role !== 'assistant') continue
    if (message.id === finalAssistant?.id) {
      if (bodyReasoning) appendFoldEntry({ kind: 'reasoning', key: `${message.id}-reasoning`, text: bodyReasoning })
      else if (liveReasoning) appendFoldEntry({ kind: 'reasoning', key: `${message.id}-reasoning`, text: revealedReasoning, streaming: reasoningGrowing })
      continue
    }
    if (message.reasoning?.trim()) appendFoldEntry({ kind: 'reasoning', key: `${message.id}-reasoning`, text: message.reasoning })
    if (message.content.trim()) blocks.push({ kind: 'content', key: `${message.id}-content`, message })
  }
  // 正在生成参数的工具预览卡属于末尾工作过程；末尾没有折叠时单独起一段。
  if (streamTool && blocks[blocks.length - 1]?.kind !== 'fold') {
    blocks.push({ kind: 'fold', key: `fold-stream-${streamTool.callId}`, entries: [] })
  }
  const lastBlockIndex = blocks.length - 1

  return (
    <div className="group/segment flex min-w-0 flex-col gap-1.5">
      {blocks.map((block, index) => {
        if (block.kind === 'content') {
          return <AssistantMarkdown key={block.key} content={block.message.content} components={components} projectPath={projectPath} previewRootRef={previewRootRef} streaming={false} />
        }
        const isTail = index === lastBlockIndex
        const foldRunning = block.entries.some((entry) => entry.kind === 'tools' && entry.messages.some((message) => message.tool && (message.tool.status === 'running' || message.tool.status === 'waiting-approval')))
        // 末尾折叠在模型还没写正文时保持“进行中”；正文一开始输出就按工作结束处理。
        const foldWorking = foldRunning || (isTail && (Boolean(streamTool) || (active && !bodyContent)))
        return <AgentWorkFold key={block.key} entries={block.entries} working={foldWorking} active={isTail && active} streamTool={isTail ? streamTool : null} pinnedToBottom={pinnedToBottom} />
      })}
      {revealedReasoning && !liveReasoning ? <AgentReasoning text={revealedReasoning} streaming={reasoningGrowing} /> : null}
      {revealedBody ? <AssistantMarkdown content={revealedBody} components={components} projectPath={projectPath} previewRootRef={previewRootRef} streaming={bodyGrowing} /> : null}
      {metaTime ? (
        <div className={`flex items-center gap-1.5 self-start text-[11px] text-[color:var(--color-muted-foreground)] transition-opacity ${forceMeta ? 'opacity-100' : running ? 'hidden' : trailing ? 'opacity-100' : 'opacity-0 group-hover/segment:opacity-100 group-focus-within/segment:opacity-100'}`}>
          {bodyContent ? (
            <button
              type="button"
              onClick={copyBody}
              title={copied ? t('common.copied') : t('localAgent.messageActions.copy')}
              aria-label={t('localAgent.messageActions.copy')}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[color:var(--color-success)]" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />}
            </button>
          ) : null}
          {meta ? (
            <Tooltip
              delayMs={120}
              interactive={false}
              contentClassName="agent-message-meta-tooltip"
              content={
                <div className="grid min-w-[120px] grid-cols-[auto_1fr] gap-x-4 gap-y-0.5">
                  <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.status')}</span>
                  <span className="text-right font-medium text-[color:var(--color-foreground)]">{t(localAgentStatusLabelKey(meta.status))}</span>
                  <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.duration')}</span>
                  <span className="text-right tabular-nums text-[color:var(--color-foreground)]">{formatDuration(meta.durationMs)}</span>
                  <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.model')}</span>
                  <span className="text-right tabular-nums text-[color:var(--color-foreground)]">{meta.modelCalls}</span>
                </div>
              }
            >
              {metaTime}
            </Tooltip>
          ) : (
            metaTime
          )}
        </div>
      ) : null}
    </div>
  )
})
