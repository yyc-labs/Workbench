import { Bot, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { LocalAgentSubagentInfo, LocalAgentSubagentTranscript, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { Collapse } from '../../components/ui/collapse'
import { useI18n } from '../../i18n'
import { localAgentToolStatusKey } from './agent.ui'

/**
 * 运行中轮询间隔：worker 侧轨迹落盘按 500ms 节流，1.2s 轮询足以跟上步骤节奏，
 * 又不会让主进程为了一张卡反复读盘。
 */
const LIVE_REFRESH_MS = 1200

/** 折叠行最多递归几层：设置里子代理深度上限是 6，这里同量级即可，避免恶意/离谱数据把界面拉爆。 */
const MAX_TRACE_DEPTH = 6

/** 读一份轨迹：运行中持续刷新，结束后停在最后一次读到的内容。 */
function useSubagentTranscript(path: string, active: boolean) {
  const [transcript, setTranscript] = useState<LocalAgentSubagentTranscript | null>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let cancelled = false
    let timer: number | null = null
    setLoading(true)
    const read = () => {
      window.electronAPI
        .readAgentRuntimeNativeSubagentTranscript(path)
        .then((value) => {
          if (cancelled) return
          setTranscript(value)
          setLoading(false)
        })
        .catch(() => {
          if (!cancelled) setLoading(false)
        })
    }
    read()
    if (active) timer = window.setInterval(read, LIVE_REFRESH_MS)
    return () => {
      cancelled = true
      if (timer !== null) window.clearInterval(timer)
    }
  }, [path, active])
  return { transcript, loading }
}

/** 普通步骤行：工具名 + 状态 + 摘要，或子代理/父代理输出的文本。 */
function TraceRow({ tool, content, role }: { tool?: LocalAgentToolInfo; content: string; role: string }) {
  const { t } = useI18n()
  if (tool) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-[color:var(--color-muted-foreground)]">
        <span className="shrink-0 font-mono">{tool.name}</span>
        <span className="shrink-0 text-[10px]">{t(localAgentToolStatusKey(tool.status))}</span>
        <span className="min-w-0 flex-1 truncate">{tool.summary ?? tool.target ?? ''}</span>
      </div>
    )
  }
  if (!content.trim()) return null
  return <p className={`whitespace-pre-wrap break-words ${role === 'assistant' ? 'text-[color:var(--color-foreground)]/85' : 'text-[color:var(--color-muted-foreground)]'}`}>{content}</p>
}

/**
 * 子代理里的子代理：同一份轨迹里出现 run_subagent 时，渲染成可折叠的下一层时间线。
 * 层级来自落盘的 depth，默认跟着运行状态展开，结束后默认收起（回看时点开即可）。
 */
function NestedSubagentRow({ info, depth }: { info: LocalAgentSubagentInfo; depth: number }) {
  const { t } = useI18n()
  const running = info.status === 'running'
  const [open, setOpen] = useState(running)
  const canNest = depth < MAX_TRACE_DEPTH
  return (
    <div className="rounded-[10px] border border-[color:var(--color-border)]/60">
      <button type="button" onClick={() => setOpen((current) => !current)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-2 py-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]">
        {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
        <Bot className="h-3 w-3 shrink-0" strokeWidth={1.8} />
        <span className="shrink-0 font-medium">{t('localAgent.subagent.cardLabel')}</span>
        {info.depth > 0 ? <span className="shrink-0 text-[10px]">{t('localAgent.subagent.depthTag', { depth: String(info.depth) })}</span> : null}
        <span className="shrink-0 text-[10px] tabular-nums">{t('localAgent.subagent.traceSteps', { count: String(info.steps) })}</span>
        {running ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={1.8} /> : <span className={`shrink-0 text-[10px] ${info.status === 'success' ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-muted-foreground)]'}`}>{info.status === 'success' ? '✓' : '!'}</span>}
        <span className="min-w-0 flex-1 truncate text-[color:var(--color-foreground)]/70">{info.goal}</span>
      </button>
      <Collapse open={open}>
        {info.transcriptPath && canNest ? (
          <div className="border-t border-[color:var(--color-border)]/60">
            <AgentSubagentTrace path={info.transcriptPath} active={running} depth={depth + 1} />
          </div>
        ) : (
          <p className="border-t border-[color:var(--color-border)]/60 px-2 py-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">{info.transcriptPath ? t('localAgent.subagent.traceDepthLimit') : t('localAgent.subagent.liveWaiting')}</p>
        )}
      </Collapse>
    </div>
  )
}

/**
 * 子代理轨迹：只读时间线，不进入任何模型上下文。
 *
 * 运行中持续刷新（子代理把每一步落盘后这里就能看到），结束后停在最后一次读到的内容；
 * 轨迹里再出现的子代理会递归渲染成下一层可折叠时间线。
 */
export function AgentSubagentTrace({ path, active, depth = 0 }: { path: string; active: boolean; depth?: number }) {
  const { t } = useI18n()
  const { transcript, loading } = useSubagentTranscript(path, active)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 运行中自动跟到底部：用户看到的是最新一步，而不是从头翻。
  const followTailRef = useRef(true)

  const steps = transcript?.messages.filter((message) => message.role !== 'user').length ?? 0
  useEffect(() => {
    const node = scrollRef.current
    if (!node || !active || !followTailRef.current) return
    node.scrollTop = node.scrollHeight
  }, [transcript, active, steps])

  if (loading) return <p className="px-3 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceLoading')}</p>
  if (!transcript || transcript.messages.length === 0) {
    return <p className="px-3 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceEmpty')}</p>
  }
  return (
    <div
      ref={scrollRef}
      onScroll={(event) => {
        // 用户往上翻就不再抢他的滚动位置；回到底部附近重新跟随。
        const node = event.currentTarget
        followTailRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24
      }}
      className={`overflow-auto overscroll-contain px-3 py-2 ${depth === 0 ? 'max-h-[260px]' : 'max-h-[220px]'}`}
    >
      <div className="space-y-1">
        {transcript.messages
          .filter((message) => message.role !== 'user')
          .map((message) => (
            <div key={message.id} className="text-[11px] leading-5">
              {message.tool?.subagent ? <NestedSubagentRow info={message.tool.subagent} depth={depth} /> : <TraceRow tool={message.tool} content={message.content} role={message.role} />}
            </div>
          ))}
      </div>
    </div>
  )
}
