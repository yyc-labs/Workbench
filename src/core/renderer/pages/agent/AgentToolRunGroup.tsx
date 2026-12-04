import { CheckCircle2, ChevronDown, Loader2 } from 'lucide-react'
import { useMemo } from 'react'
import type { LocalAgentToolInfo } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'

/**
 * 工具组的**组头**（原来的 AgentToolRunGroup 只保留这一半）。
 *
 * 组内的卡片不再由本组件整体挂载：卡片是虚拟滚动的行，开合状态由外层
 * AgentWorkFold 持有，因此这里只负责「标题 + 计数 + 开合按钮」。
 */

type AgentToolGroupHeaderProps = {
  tools: LocalAgentToolInfo[]
  open: boolean
  onToggle: () => void
}

export function AgentToolGroupHeader({ tools, open, onToggle }: AgentToolGroupHeaderProps) {
  const { t } = useI18n()
  const runningTools = tools.filter((tool) => tool.status === 'running' || tool.status === 'waiting-approval')
  const running = runningTools.length > 0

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
    <button type="button" className={`relative inline-flex max-w-full items-center gap-2 rounded-full px-2.5 py-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]/60 ${running ? 'agent-run-sweep overflow-hidden' : ''}`} onClick={onToggle} aria-expanded={open}>
      {running ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-primary)]" strokeWidth={2} /> : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-success)]" strokeWidth={1.8} />}
      <span className="min-w-0 max-w-[520px] truncate text-xs font-medium text-[color:var(--color-foreground)]">{running ? label : doneLabel}</span>
      {failedCount > 0 ? <span className="shrink-0 text-[10px] text-[color:var(--color-warning)]">{t('localAgent.toolGroup.failed', { count: String(failedCount) })}</span> : null}
      <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">
        {tools.filter((tool) => tool.status === 'success').length}/{tools.length}
      </span>
      <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform duration-300 ${open ? 'rotate-180' : ''}`} />
    </button>
  )
}
