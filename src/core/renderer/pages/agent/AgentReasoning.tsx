import { ChevronDown, Lightbulb, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { STREAM_TAIL_CHARS, STREAM_TAIL_CLASS, STREAM_TAIL_SETTLE_MS } from './agent.streamTail'

const AUTO_COLLAPSE_DELAY_MS = 900

type AgentReasoningProps = {
  text: string
  streaming: boolean
}

/** 思考内容：流式期间展开实时展示，结束后自动收起，用户点过就不再自动开合。 */
export function AgentReasoning({ text, streaming }: AgentReasoningProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(streaming)
  // 只记“用户手动收起”：收起后不再自动展开；用户再展开则恢复默认开合逻辑。
  const userCollapsedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const stickToBottomRef = useRef(true)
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
    const timer = setTimeout(() => setOpen(false), AUTO_COLLAPSE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [streaming])

  // 思考区限高后需要自己吸底：流式期间跟随最新内容，但用户向上翻看时不打扰。
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !open || !streaming || !stickToBottomRef.current) return
    element.scrollTop = element.scrollHeight
  }, [text, open, streaming])

  return (
    <div className="min-w-0">
      <button
        type="button"
        className="-ml-2 inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-left transition-colors hover:bg-[color:var(--color-accent)]/60"
        onClick={() => {
          const next = !open
          userCollapsedRef.current = !next
          setOpen(next)
        }}
        aria-expanded={open}
      >
        {streaming ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} /> : <Lightbulb className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
        <span className="shrink-0 text-xs font-medium text-[color:var(--color-muted-foreground)]">{t(streaming ? 'localAgent.reasoning.active' : 'localAgent.reasoning.title')}</span>
        <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]/80">{t('localAgent.reasoning.chars', { count: String(text.length) })}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <div className="min-h-0 overflow-hidden">
          <div
            ref={scrollRef}
            className="mt-1 ml-1.5 max-h-[min(40vh,240px)] overflow-y-auto border-l border-[color:var(--color-border)] pl-3"
            onScroll={() => {
              const element = scrollRef.current
              if (!element) return
              stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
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
