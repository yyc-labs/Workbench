import { ArrowDownToLine, ArrowLeftRight, Globe, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react'
import { type MutableRefObject, useEffect } from 'react'
import { AppHeaderPortal } from '../../app/AppHeaderSlots'
import { Input } from '../../components/ui/input'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'

/** 会话页头部悬浮卡里可展开的面板（与右面板按钮一一对应）。 */
export type SessionToolbarPanel = 'rendering' | 'handoffs' | 'global'

interface SessionSearchGroupProps {
  searchQuery: string
  onSearchQueryChange: (value: string) => void
  searchInputRef: MutableRefObject<HTMLInputElement | null>
  onCardClose: () => void
}

/**
 * 悬浮卡左面板：搜索框。卡片内容只在展开时挂载，所以挂载即聚焦、
 * 卸载即通知宿主收起浮层；搜索词本身由宿主持有，收起后仍然生效。
 */
function SessionSearchGroup({ searchQuery, onSearchQueryChange, searchInputRef, onCardClose }: SessionSearchGroupProps) {
  const { t } = useI18n()

  useEffect(() => {
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => {
      cancelAnimationFrame(frame)
      onCardClose()
    }
  }, [onCardClose, searchInputRef])

  return (
    <div className="relative w-[clamp(220px,26vw,420px)]">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
      <Input
        ref={searchInputRef}
        value={searchQuery}
        onChange={(event) => onSearchQueryChange(event.target.value)}
        placeholder={t('agentHistory.searchPlaceholder')}
        textSize="xs"
        className="h-8 rounded-full border-0 py-1 pl-9 pr-8 text-[color:var(--color-foreground)] placeholder:text-[color:var(--color-muted-foreground)] focus-visible:ring-0 focus-visible:ring-offset-0"
        style={{ background: 'transparent', boxShadow: 'none' }}
      />
      <button
        type="button"
        className={`absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-opacity ${
          searchQuery ? 'hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]' : 'pointer-events-none opacity-0'
        }`}
        onClick={() => {
          onSearchQueryChange('')
          searchInputRef.current?.focus()
        }}
        aria-label={t('common.clearSearch')}
        title={t('common.clearSearch')}
        tabIndex={searchQuery ? 0 : -1}
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  )
}

interface SessionHeaderControlsProps {
  searchQuery: string
  onSearchQueryChange: (value: string) => void
  searchInputRef: MutableRefObject<HTMLInputElement | null>
  activePanel: SessionToolbarPanel | null
  onTogglePanel: (panel: SessionToolbarPanel) => void
  globalAnchorRef: MutableRefObject<HTMLButtonElement | null>
  handoffsAnchorRef: MutableRefObject<HTMLButtonElement | null>
  renderingAnchorRef: MutableRefObject<HTMLButtonElement | null>
  awaitingHandoffs: number
  status: 'loading' | 'ready' | 'error'
  hasRemoteUpdate: boolean
  scannedAt: string | null
  onRefresh: () => void
  /** 悬浮卡收起（卡片内容整体卸载）时通知宿主，避免浮层悬在失去锚点的位置。 */
  onCardClose: () => void
}

/**
 * 会话页的头部控件：搜索进悬浮卡左面板，浮层入口与刷新进右面板，
 * 取代原先页面内那条工具条。智能体筛选已移出头部，见 SessionAgentFilterRail。
 * 状态全部留在宿主 SessionHistoryPanel。
 */
export function SessionHeaderControls({ searchQuery, onSearchQueryChange, searchInputRef, activePanel, onTogglePanel, globalAnchorRef, handoffsAnchorRef, renderingAnchorRef, awaitingHandoffs, status, hasRemoteUpdate, scannedAt, onRefresh, onCardClose }: SessionHeaderControlsProps) {
  const { t, formatDateTime } = useI18n()

  const panelButtonClass = (active: boolean) =>
    `quiet-control relative inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)] ${active ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : ''}`

  const refreshTitle = hasRemoteUpdate ? t('agentHistory.remoteUpdate') : scannedAt ? t('agentHistory.lastScan', { time: formatDateTime(scannedAt) }) : t('agentHistory.refresh')

  return (
    <>
      <AppHeaderPortal slot="start">
        <SessionSearchGroup searchQuery={searchQuery} onSearchQueryChange={onSearchQueryChange} searchInputRef={searchInputRef} onCardClose={onCardClose} />
      </AppHeaderPortal>

      <AppHeaderPortal slot="actions">
        <Tooltip content={t('agentHistory.globalSearch.title')}>
          <button ref={globalAnchorRef} type="button" className={panelButtonClass(activePanel === 'global')} onClick={() => onTogglePanel('global')} aria-expanded={activePanel === 'global'}>
            <Globe className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </Tooltip>
        <Tooltip content={t('agentHistory.handoffRecords.title')}>
          <button ref={handoffsAnchorRef} type="button" className={panelButtonClass(activePanel === 'handoffs')} onClick={() => onTogglePanel('handoffs')} aria-expanded={activePanel === 'handoffs'}>
            <ArrowLeftRight className="h-4 w-4" strokeWidth={1.8} />
            {awaitingHandoffs > 0 && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />}
          </button>
        </Tooltip>
        <Tooltip content={t('agentHistory.rendering.configure')}>
          <button ref={renderingAnchorRef} type="button" className={panelButtonClass(activePanel === 'rendering')} onClick={() => onTogglePanel('rendering')} aria-expanded={activePanel === 'rendering'}>
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </Tooltip>
        <Tooltip content={refreshTitle}>
          <button
            type="button"
            className={`quiet-control inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
              status === 'loading' ? 'text-[color:var(--color-muted-foreground)]' : hasRemoteUpdate ? 'text-primary hover:text-primary' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'
            }`}
            aria-label={refreshTitle}
            onClick={onRefresh}
          >
            {status === 'loading' ? <RefreshCw className="h-4 w-4 animate-spin" strokeWidth={1.8} /> : hasRemoteUpdate ? <ArrowDownToLine className="h-4 w-4" strokeWidth={1.8} /> : <RefreshCw className="h-4 w-4" strokeWidth={1.8} />}
          </button>
        </Tooltip>
      </AppHeaderPortal>
    </>
  )
}
