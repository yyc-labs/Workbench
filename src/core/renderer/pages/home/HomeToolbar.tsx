import { BookOpenText, BotMessageSquare, FileType2, Plus, Search, Settings, SlidersHorizontal, SquareTerminal, X, Zap } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import type { AppViewPath } from '../../../shared/types'
import { AppRouteHeader } from '../../components/AppRouteHeader'
import { TerminalsQuickCard } from '../../components/terminal-collection/TerminalsQuickCard'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { useI18n } from '../../i18n'
import { HomeQuickActions } from './HomeQuickActions'

type HomeToolbarProps = {
  searchQuery: string
  onSearchChange: (value: string) => void
  onAddFolder: () => void
  onLearningCenterClick: () => void
  onAgentsClick: () => void
  onMarkdownClick: () => void
  onOpenTerminalPanel: () => void
  onSettingsClick: () => void
  onManageWorkspace: () => void
  onOpenInSeparateWindow: (viewPath: AppViewPath) => void
  searchRef: React.RefObject<HTMLInputElement>
  /** 外部（如 Ctrl+K）请求聚焦搜索的递增信号。 */
  searchFocusRequest: number
}

function HomeHeaderActionButton({ title, onClick, onContextMenu, children }: { title: string; onClick: () => void; onContextMenu?: (event: React.MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
      onClick={onClick}
      onContextMenu={onContextMenu}
      title={title}
      aria-label={title}
    >
      {children}
    </button>
  )
}

function HomeToolbar({ searchQuery, onSearchChange, onAddFolder, onLearningCenterClick, onAgentsClick, onMarkdownClick, onOpenTerminalPanel, onSettingsClick, onManageWorkspace, onOpenInSeparateWindow, searchRef, searchFocusRequest }: HomeToolbarProps) {
  const { t } = useI18n()
  // 带着筛选结果回到首页时直接展开卡片，避免筛选生效但搜索框不可见。
  const [cardOpen, setCardOpen] = useState(() => searchQuery.trim().length > 0)

  useEffect(() => {
    if (!searchFocusRequest) return
    setCardOpen(true)
  }, [searchFocusRequest])

  // 卡片一展开就聚焦搜索，悬浮触发后可以直接输入。
  useEffect(() => {
    if (!cardOpen) return
    const frame = requestAnimationFrame(() => searchRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [cardOpen, searchFocusRequest, searchRef])

  // 关闭卡片即丢弃搜索，避免正文仍被一个看不见的输入框过滤。
  const handleCardOpenChange = (next: boolean) => {
    setCardOpen(next)
    if (!next && searchQuery) onSearchChange('')
  }

  return (
    <AppRouteHeader
      title={t('common.runtime')}
      icon={
        <span className="quiet-control inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px]" style={{ color: 'var(--color-primary)' }}>
          <Zap className="h-3.5 w-3.5" strokeWidth={1.8} />
        </span>
      }
      cardLabel={t('common.pageActions')}
      cardOpen={cardOpen}
      onCardOpenChange={handleCardOpenChange}
      renderCard={() => ({
        center: (
          <div className="relative w-[clamp(220px,26vw,420px)]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
            <Input
              ref={searchRef}
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={t('common.searchProjects')}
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
                onSearchChange('')
                searchRef.current?.focus()
              }}
              aria-label={t('common.clearSearch')}
              title={t('common.clearSearch')}
              tabIndex={searchQuery ? 0 : -1}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ),
        end: (
          <>
            <HomeQuickActions />
            <HomeHeaderActionButton
              title={t('common.learningCenter')}
              onClick={onLearningCenterClick}
              onContextMenu={(event) => {
                event.preventDefault()
                onOpenInSeparateWindow('/learning')
              }}
            >
              <BookOpenText className="h-4 w-4" strokeWidth={1.8} />
            </HomeHeaderActionButton>
            <HomeHeaderActionButton title={t('localAgent.globalTitle')} onClick={onAgentsClick}>
              <BotMessageSquare className="h-4 w-4" strokeWidth={1.8} />
            </HomeHeaderActionButton>
            <HomeHeaderActionButton
              title={t('markdownDocument.title')}
              onClick={onMarkdownClick}
              onContextMenu={(event) => {
                event.preventDefault()
                onOpenInSeparateWindow('/markdown')
              }}
            >
              <FileType2 className="h-4 w-4" strokeWidth={1.8} />
            </HomeHeaderActionButton>
            <TerminalsQuickCard>
              <HomeHeaderActionButton title={`${t('terminalCollection.title')} (Ctrl+J)`} onClick={onOpenTerminalPanel}>
                <SquareTerminal className="h-4 w-4" strokeWidth={1.8} />
              </HomeHeaderActionButton>
            </TerminalsQuickCard>
            <HomeHeaderActionButton title={t('common.manageFoldersAndTags')} onClick={onManageWorkspace}>
              <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} />
            </HomeHeaderActionButton>
            <HomeHeaderActionButton title={t('common.settings')} onClick={onSettingsClick}>
              <Settings className="h-4 w-4" strokeWidth={1.8} />
            </HomeHeaderActionButton>
            <Button size="sm" className="ml-1 h-8 gap-1.5 rounded-full bg-primary px-3 text-xs text-white shadow-sm hover:bg-primary-hover" onClick={onAddFolder} title={t('common.newProject')} aria-label={t('common.newProject')}>
              <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span className="app-route-card__label">{t('common.newProject')}</span>
            </Button>
          </>
        ),
      })}
    />
  )
}

export { HomeToolbar }
