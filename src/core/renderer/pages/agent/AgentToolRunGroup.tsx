import { CheckCircle2, ChevronDown, Loader2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentMessage } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { AgentToolCard } from './AgentToolCard'

const AUTO_COLLAPSE_DELAY_MS = 900

type AgentToolRunGroupProps = {
  messages: LocalAgentMessage[]
  /** 运行仍活跃且这是最后一块内容：下一个工具可能随时加入，先不要自动折叠。 */
  active?: boolean
}

export function AgentToolRunGroup({ messages, active = false }: AgentToolRunGroupProps) {
  const { t } = useI18n()
  const tools = messages.flatMap((message) => (message.tool ? [message.tool] : []))
  const runningTools = tools.filter((tool) => tool.status === 'running' || tool.status === 'waiting-approval')
  const running = runningTools.length > 0
  const [open, setOpen] = useState(running)
  // 只记“用户手动收起”：收起后不再自动展开；用户再展开则恢复默认开合逻辑。
  const userCollapsedRef = useRef(false)

  useEffect(() => {
    if (userCollapsedRef.current) return
    if (running) {
      setOpen(true)
      return
    }
    // 运行未结束时不折叠：否则在下一步工具调用到达前会先收起再展开。
    if (active) return
    const timer = setTimeout(() => setOpen(false), AUTO_COLLAPSE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [running, active])

  const label = running ? t('localAgent.toolGroup.current', { tools: runningTools.map((tool) => t(`localAgent.tools.${tool.name}.title`)).join(' · ') }) : t('localAgent.toolGroup.done', { count: String(tools.length) })
  // 折叠后别只剩一个数字：按工具类型给出“做了什么”的摘要，最多 3 类，其余用 +N。
  const breakdown = useMemo(() => {
    const counts = new Map<string, number>()
    for (const tool of tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1)
    return [...counts.entries()].sort((left, right) => right[1] - left[1])
  }, [tools])
  const failedCount = tools.filter((tool) => tool.status === 'failed' || tool.status === 'rejected' || tool.status === 'interrupted').length
  const doneLabel = useMemo(() => {
    if (breakdown.length === 0) return label
    const shown = breakdown.slice(0, 3).map(([name, count]) => `${t(`localAgent.tools.${name}.title`)} ×${count}`)
    const rest = breakdown.length - Math.min(3, breakdown.length)
    return rest > 0 ? `${shown.join(' · ')} · +${rest}` : shown.join(' · ')
  }, [breakdown, label, t])

  return (
    <div>
      <button
        type="button"
        className={`relative inline-flex max-w-full items-center gap-2 rounded-full px-2.5 py-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]/60 ${running ? 'agent-run-sweep overflow-hidden' : ''}`}
        onClick={() => {
          const next = !open
          userCollapsedRef.current = !next
          setOpen(next)
        }}
        aria-expanded={open}
      >
        {running ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-primary)]" strokeWidth={2} /> : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-success)]" strokeWidth={1.8} />}
        <span className="min-w-0 max-w-[520px] truncate text-xs font-medium text-[color:var(--color-foreground)]">{running ? label : doneLabel}</span>
        {failedCount > 0 ? <span className="shrink-0 text-[10px] text-[color:var(--color-warning)]">{t('localAgent.toolGroup.failed', { count: String(failedCount) })}</span> : null}
        <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">
          {tools.filter((tool) => tool.status === 'success').length}/{tools.length}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <div className="min-h-0 overflow-hidden">
          <div className="ml-4 mt-1.5 space-y-1.5 border-l border-[color:var(--color-border)] pl-3">{messages.map((message) => (message.tool ? <AgentToolCard key={message.id} tool={message.tool} startedAt={message.at} flat /> : null))}</div>
        </div>
      </div>
    </div>
  )
}
