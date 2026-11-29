import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '../../../components/ui/button'
import { Tooltip } from '../../../components/ui/tooltip'
import { useI18n } from '../../../i18n'

type LearningSidebarRailButtonProps = {
  side: 'left' | 'right'
  collapsed: boolean
  onClick: () => void
  className: string
}

export function LearningSidebarRailButton({ side, collapsed, onClick, className }: LearningSidebarRailButtonProps) {
  const { t } = useI18n()
  const label = side === 'left' ? (collapsed ? t('learning.sidebarRail.expandLeft') : t('learning.sidebarRail.collapseLeft')) : collapsed ? t('learning.sidebarRail.expandRight') : t('learning.sidebarRail.collapseRight')
  const Icon = side === 'left' ? (collapsed ? ChevronRight : ChevronLeft) : collapsed ? ChevronLeft : ChevronRight

  // 折叠态：与会话页操作轨同款的悬浮卡片（图标 + 短文字竖排），由调用方负责垂直居中定位。
  if (collapsed) {
    return (
      <Tooltip content={label} side={side === 'left' ? 'right' : 'left'}>
        <div role="group" aria-label={label} className={`flex rounded-[22px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] px-1.5 py-2 shadow-[var(--shadow-popover)] backdrop-blur-md ${className}`}>
          <button
            type="button"
            onClick={onClick}
            aria-label={label}
            className="inline-flex w-12 shrink-0 flex-col items-center gap-0.5 rounded-2xl px-1 py-1.5 text-[10px] leading-none text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]"
          >
            <Icon className="h-4 w-4" strokeWidth={1.8} />
            <span className="max-w-full truncate">{t('common.sidebar.expandShort')}</span>
          </button>
        </div>
      </Tooltip>
    )
  }

  return (
    <Button type="button" variant="outline" size="icon" className={`h-8 w-8 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)]/96 shadow-[0_8px_20px_rgba(15,23,42,0.10)] backdrop-blur-md ${className}`} onClick={onClick} aria-label={label} title={label}>
      <Icon className="h-3.5 w-3.5" />
    </Button>
  )
}
