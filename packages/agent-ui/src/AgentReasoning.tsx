import { ChevronDown, Lightbulb, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useAgentUi } from './services'
import { STREAM_TAIL_CHARS, STREAM_TAIL_CLASS, STREAM_TAIL_SETTLE_MS } from './streamTail'
import { useHoverCapability } from './ui/useHoverCapability'

/** 鼠标移出这段思考后等这么久再收起，与工作过程折叠保持一致。 */
const AUTO_COLLAPSE_DELAY_MS = 600

type AgentReasoningProps = {
  text: string
  streaming: boolean
}

/** 思考内容：流式期间展开实时展示；结束后等鼠标移出这一块再自动收起，用户点过就不再自动开合。 */
export function AgentReasoning({ text, streaming }: AgentReasoningProps) {
  const { t } = useAgentUi()
  const [open, setOpen] = useState(streaming)
  // 只记“用户手动收起”：收起后不再自动展开；用户再展开则恢复默认开合逻辑。
  const userCollapsedRef = useRef(false)
  // 用户手动展开过：触屏没有 hover 态，点开就该留住，不能再靠「指针移出」把它收回去。
  const userOpenedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const stickToBottomRef = useRef(true)
  /** 指针还停在这段思考里 = 用户正在看，先不收；移出去后重新计时。 */
  const [hovering, setHovering] = useState(false)
  // 触屏（手机/平板）没有 hover：下面所有“移出再收”的逻辑都要让位给用户点击。
  const canHover = useHoverCapability()
  /** 收起期间的固定内容高度：流式文本还在长，盒子边缩边长会看着来回冕。 */
  const [frozenHeight, setFrozenHeight] = useState<number | null>(null)
  /** 上一次 scroll 处理时的内容高度：用来区分「用户拖滚动条」和「流式文字长高」。 */
  const lastScrollHeightRef = useRef(0)
  const [tailPhase, setTailPhase] = useState<'active' | 'settling' | 'off'>(streaming ? 'active' : 'off')
  const tailLength = tailPhase === 'off' ? 0 : Math.min(STREAM_TAIL_CHARS, text.length)
  const headText = tailLength > 0 ? text.slice(0, text.length - tailLength) : text
  const tailText = tailLength > 0 ? text.slice(text.length - tailLength) : ''

  // 结束后保留 span 让渐隐平滑收回实色，再恢复普通文本；重新流式则立即恢复。
  useEffect(() => {
    if (streaming) {
      setTailPhase('active')
      return
    }
    setTailPhase((current) => (current === 'active' ? 'settling' : current))
    const timer = setTimeout(() => setTailPhase('off'), STREAM_TAIL_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [streaming])

  useEffect(() => {
    if (userCollapsedRef.current) return
    if (streaming) {
      setOpen(true)
      stickToBottomRef.current = true
      return
    }
    // 鼠标还停在这段思考上：等它移出去再重新计时。
    if (hovering) return
    // 触屏没有 hover：用户自己点开的思考不该被“移出即收起”抢走；流式结束后自动收起仍照旧。
    if (!canHover && userOpenedRef.current) return
    const timer = setTimeout(() => {
      // 定时器落地时再确认一次：可能正好在倒计时中用户才点开。
      if (!canHover && userOpenedRef.current) return
      setOpen(false)
    }, AUTO_COLLAPSE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [streaming, hovering, canHover])

  // 用户主动上滚要同步解除跟随：等 scroll 事件到了，流式输出的下一帧渲染已经把位置写回底部。
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !open || !streaming) return
    const release = () => {
      stickToBottomRef.current = false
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
  }, [open, streaming])

  useEffect(() => {
    if (open) setFrozenHeight(null)
  }, [open])

  // 思考区限高后需要自己吸底：流式期间跟随最新内容，但用户向上翻看时不打扰。
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !open || !streaming || !stickToBottomRef.current) return
    element.scrollTop = element.scrollHeight
  }, [text, open, streaming])

  return (
    <div className="min-w-0" onPointerEnter={canHover ? () => setHovering(true) : undefined} onPointerLeave={canHover ? () => setHovering(false) : undefined}>
      <button
        type="button"
        className="-ml-2 inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-left transition-colors hover:bg-[color:var(--color-accent)]/60"
        onClick={() => {
          const next = !open
          userCollapsedRef.current = !next
          userOpenedRef.current = next
          // 收起时钉住内容盒高度：后续 token 继续把它长高，就会跟“正在缩的外层”打架。
          const element = scrollRef.current
          setFrozenHeight(!next && element ? element.offsetHeight : null)
          setOpen(next)
        }}
        aria-expanded={open}
      >
        {streaming ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} /> : <Lightbulb className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
        <span className="shrink-0 text-xs font-medium text-[color:var(--color-muted-foreground)]">{t(streaming ? 'localAgent.reasoning.active' : 'localAgent.reasoning.title')}</span>
        <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]/80">{t('localAgent.reasoning.chars', { count: String(text.length) })}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
      </button>
      <div
        className={`grid ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
        style={{
          transitionProperty: 'grid-template-rows, opacity',
          transitionTimingFunction: 'ease-out',
          // 与工具折叠一致：展开先长开再淡入，收起先淡出再收高度，两段之间差一拍，不会“啪”一下。
          transitionDuration: open ? '300ms, 260ms' : '450ms, 140ms',
          transitionDelay: open ? '0ms, 120ms' : '40ms, 0ms',
        }}
      >
        <div className="min-h-0 overflow-hidden">
          <div
            ref={scrollRef}
            style={frozenHeight !== null ? { height: frozenHeight } : undefined}
            className="scrollbar-quiet mt-1 ml-1.5 max-h-[min(40vh,240px)] overflow-x-hidden overflow-y-auto border-l border-[color:var(--color-border)] pl-3 [scrollbar-gutter:stable]"
            onScroll={() => {
              const element = scrollRef.current
              if (!element) return
              const distance = element.scrollHeight - element.scrollTop - element.clientHeight
              const heightChanged = element.scrollHeight !== lastScrollHeightRef.current
              lastScrollHeightRef.current = element.scrollHeight
              // 滚回底部就恢复跟随。
              if (distance < 48) {
                stickToBottomRef.current = true
                return
              }
              // 内容高度没变却离开了底部 = 用户自己拖的滚动条；高度在变则由滚轮/触摸同步解除。
              if (!heightChanged) stickToBottomRef.current = false
            }}
          >
            <p className={`whitespace-pre-wrap break-words text-xs leading-6 text-[color:var(--color-muted-foreground)] ${tailPhase === 'settling' ? 'agent-stream-tail-settling' : ''}`}>
              {headText}
              {tailText ? <span className={STREAM_TAIL_CLASS}>{tailText}</span> : null}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
