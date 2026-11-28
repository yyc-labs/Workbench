import { Layers } from 'lucide-react'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { sessionAgentIcon } from './sessionAgentMeta'

interface SessionAgentFilterRailProps {
  agentFilter: string
  agentOptions: ReadonlyArray<{ value: string; label: string }>
  providers: readonly AgentHistoryProviderInfo[]
  onAgentFilterChange: (value: string) => void
}

/**
 * 页面右侧常驻的智能体筛选卡：竖排图标、悬浮显示名字，点击即按该智能体过滤会话。
 * 取代原先头部悬浮卡里的来源下拉框。
 */
export function SessionAgentFilterRail({ agentFilter, agentOptions, providers, onAgentFilterChange }: SessionAgentFilterRailProps) {
  const { t } = useI18n()

  return (
    <div
      role="group"
      aria-label={t('agentHistory.filterByAgent')}
      className="absolute right-2 top-1/2 z-20 flex max-h-[70%] -translate-y-1/2 flex-col gap-1 overflow-y-auto rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] px-1.5 py-2 shadow-[var(--shadow-popover)] backdrop-blur-md"
    >
      {agentOptions.map((option) => {
        const active = option.value === agentFilter
        const Icon = option.value === 'all' ? Layers : sessionAgentIcon(option.value, providers)
        return (
          <Tooltip key={option.value} content={option.label} side="left">
            <button
              type="button"
              aria-pressed={active}
              onClick={() => onAgentFilterChange(option.value)}
              className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${active ? 'bg-primary text-white shadow-sm hover:bg-primary-hover' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'}`}
            >
              <Icon className="h-4 w-4" strokeWidth={1.8} />
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}
