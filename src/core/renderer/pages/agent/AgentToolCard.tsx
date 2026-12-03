import { ChevronDown, ChevronRight, FileText, FolderTree, Image, ListTodo, ListTree, Loader2, PencilLine, Play, ScrollText, Search, Square, Terminal } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { localAgentToolStatusKey } from './agent.ui'

const TOOL_ICONS = {
  list_files: FolderTree,
  read_file: FileText,
  read_image: Image,
  search_text: Search,
  write_file: PencilLine,
  replace_in_file: PencilLine,
  run_command: Terminal,
  update_plan: ListTodo,
  app_list_run_tasks: ListTree,
  app_start_run_task: Play,
  app_stop_run_task: Square,
  app_get_run_task_output: ScrollText,
} as const

function toolIcon(name: string) {
  return TOOL_ICONS[name as keyof typeof TOOL_ICONS] ?? PencilLine
}

function statusColor(status: LocalAgentToolInfo['status']): string {
  switch (status) {
    case 'success':
      return 'text-[color:var(--color-success)]'
    case 'failed':
      return 'text-[color:var(--color-destructive)]'
    case 'rejected':
      return 'text-[color:var(--color-warning)]'
    case 'waiting-approval':
      return 'text-[color:var(--color-warning)]'
    default:
      return 'text-[color:var(--color-muted-foreground)]'
  }
}

/** 亚秒级工具（文件读写）显示毫秒，避免一律显示 0.0s。 */
function formatToolDuration(durationMs: number): string {
  if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`
  return `${Math.floor(durationMs / 60_000)}m ${Math.round((durationMs % 60_000) / 1000)}s`
}

export function AgentToolCard({ tool, startedAt, flat = false }: { tool: LocalAgentToolInfo; startedAt?: number; flat?: boolean }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const Icon = toolIcon(tool.name)
  const hasDetail = Boolean(tool.detail)
  // 运行中的卡没有 durationMs：按消息创建时间本地走表，让用户知道已经跑了多久。
  const ticking = tool.status === 'running' && startedAt !== undefined
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 100)
    return () => window.clearInterval(timer)
  }, [ticking])
  const elapsedMs = typeof tool.durationMs === 'number' ? tool.durationMs : ticking ? Math.max(0, now - (startedAt ?? now)) : null
  return (
    <div className={flat ? 'rounded-[12px] bg-[color:var(--color-accent)]/30' : 'rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/60'}>
      <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => hasDetail && setExpanded((current) => !current)} aria-expanded={hasDetail ? expanded : undefined}>
        <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-accent)]/70 text-[color:var(--color-foreground)]">
          <Icon className="h-3.5 w-3.5" strokeWidth={1.8} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-xs font-medium text-[color:var(--color-foreground)]">
            <span className="shrink-0">{t(`localAgent.tools.${tool.name}.title`)}</span>
            {tool.status === 'running' ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} /> : null}
            <span className={`shrink-0 text-[10px] ${statusColor(tool.status)}`}>{t(localAgentToolStatusKey(tool.status))}</span>
            {tool.shell ? <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{tool.shell}</span> : null}
            {tool.exitCode !== undefined && tool.exitCode !== null ? <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">exit {tool.exitCode}</span> : null}
          </span>
          {tool.target ? <span className="mt-0.5 line-clamp-2 block font-mono text-[11px] leading-4 break-all text-[color:var(--color-muted-foreground)]">{tool.target}</span> : null}
          {tool.summary ? <span className="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{tool.summary}</span> : null}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[10px] text-[color:var(--color-muted-foreground)]">
          {elapsedMs !== null ? <span className={`tabular-nums${ticking ? ' text-[color:var(--color-primary)]' : ''}`}>{formatToolDuration(elapsedMs)}</span> : null}
          {hasDetail ? expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" /> : null}
        </span>
      </button>
      {expanded && hasDetail ? <pre className="max-h-[420px] overflow-auto border-t border-[color:var(--color-border)] px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] whitespace-pre-wrap">{tool.detail}</pre> : null}
    </div>
  )
}
