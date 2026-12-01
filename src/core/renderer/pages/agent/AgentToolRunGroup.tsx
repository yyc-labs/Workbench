import { CheckCircle2, ChevronDown, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { LocalAgentMessage } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { AgentToolCard } from './AgentToolCard'

const AUTO_COLLAPSE_DELAY_MS = 900

type AgentToolRunGroupProps = {
  messages: LocalAgentMessage[]
}

export function AgentToolRunGroup({ messages }: AgentToolRunGroupProps) {
  const { t } = useI18n()
  const tools = messages.flatMap((message) => (message.tool ? [message.tool] : []))
  const runningTools = tools.filter((tool) => tool.status === 'running' || tool.status === 'waiting-approval')
  const running = runningTools.length > 0
  const [open, setOpen] = useState(running)
  const userToggledRef = useRef(false)

  useEffect(() => {
    if (running) {
      setOpen(true)
      return
    }
    if (userToggledRef.current) return
    const timer = setTimeout(() => setOpen(false), AUTO_COLLAPSE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [running])

  const label = running ? t('localAgent.toolGroup.current', { tools: runningTools.map((tool) => t(`localAgent.tools.${tool.name}.title`)).join(' · ') }) : t('localAgent.toolGroup.done', { count: String(tools.length) })

  return (
    <div>
      <button
        type="button"
        className={`relative inline-flex max-w-full items-center gap-2 rounded-full px-2.5 py-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]/60 ${running ? 'agent-run-sweep overflow-hidden' : ''}`}
        onClick={() => {
          userToggledRef.current = true
          setOpen((current) => !current)
        }}
        aria-expanded={open}
      >
        {running ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-primary)]" strokeWidth={2} /> : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-success)]" strokeWidth={1.8} />}
        <span className="min-w-0 max-w-[520px] truncate text-xs font-medium text-[color:var(--color-foreground)]">{label}</span>
        <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">
          {tools.filter((tool) => tool.status === 'success').length}/{tools.length}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <div className="min-h-0 overflow-hidden">
          <div className="ml-4 mt-1.5 space-y-1.5 border-l border-[color:var(--color-border)] pl-3">{messages.map((message) => (message.tool ? <AgentToolCard key={message.id} tool={message.tool} flat /> : null))}</div>
        </div>
      </div>
    </div>
  )
}
