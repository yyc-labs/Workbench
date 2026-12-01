import { Bot, BotMessageSquare, Code2, FileText, History, ListChecks } from 'lucide-react'
import { useRef } from 'react'
import { useI18n } from '../i18n'
import type { ProjectPane } from '../lib/projectPaneNavigation'

export type ProjectPaneTab = ProjectPane
export type ProjectPanePreloadIntent = 'intent' | 'navigate'
export type ProjectPanePreloadOptions = {
  intent?: ProjectPanePreloadIntent
}
export type ProjectPanePreloadHandle = {
  cancel: () => void
}
export type ProjectPanePreload = (pane: ProjectPaneTab, options?: ProjectPanePreloadOptions) => ProjectPanePreloadHandle

type ProjectPaneTabsProps = {
  activePane: ProjectPaneTab
  onPreloadPane?: ProjectPanePreload
  onSelectPane: (pane: ProjectPaneTab) => void
}

export function ProjectPaneTabs({ activePane, onPreloadPane, onSelectPane }: ProjectPaneTabsProps) {
  const { t } = useI18n()
  const preloadHandleRef = useRef<ProjectPanePreloadHandle | null>(null)
  const cancelPreloadIntent = () => {
    preloadHandleRef.current?.cancel()
    preloadHandleRef.current = null
  }
  const preloadIntent = (pane: ProjectPaneTab) => {
    cancelPreloadIntent()
    preloadHandleRef.current = onPreloadPane?.(pane, { intent: 'intent' }) ?? null
  }
  const selectPane = (pane: ProjectPaneTab) => {
    cancelPreloadIntent()
    onPreloadPane?.(pane, { intent: 'navigate' })
    onSelectPane(pane)
  }

  return (
    <div className="quiet-control flex items-center gap-1 rounded-full border border-[color:var(--color-border)] p-1" role="tablist" aria-label={t('common.workspace')}>
      <button
        type="button"
        role="tab"
        aria-selected={activePane === 'code'}
        title={t('codeWorkspace.codeTab')}
        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${activePane === 'code' ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onFocus={() => {
          preloadIntent('code')
        }}
        onMouseEnter={() => {
          preloadIntent('code')
        }}
        onMouseLeave={cancelPreloadIntent}
        onBlur={cancelPreloadIntent}
        onClick={() => selectPane('code')}
      >
        <Code2 className="h-3.5 w-3.5" />
        <span className="app-route-card__label">{t('codeWorkspace.codeTab')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activePane === 'aicommit'}
        title={t('codeWorkspace.aiCommitTab')}
        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${activePane === 'aicommit' ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onFocus={() => {
          preloadIntent('aicommit')
        }}
        onMouseEnter={() => {
          preloadIntent('aicommit')
        }}
        onMouseLeave={cancelPreloadIntent}
        onBlur={cancelPreloadIntent}
        onClick={() => selectPane('aicommit')}
      >
        <Bot className="h-3.5 w-3.5" />
        <span className="app-route-card__label">{t('codeWorkspace.aiCommitTab')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activePane === 'transcript'}
        title={t('detail.transcript')}
        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${activePane === 'transcript' ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onFocus={() => {
          preloadIntent('transcript')
        }}
        onMouseEnter={() => {
          preloadIntent('transcript')
        }}
        onMouseLeave={cancelPreloadIntent}
        onBlur={cancelPreloadIntent}
        onClick={() => selectPane('transcript')}
      >
        <FileText className="h-3.5 w-3.5" />
        <span className="app-route-card__label">{t('detail.transcript')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activePane === 'sessions'}
        title={t('agentHistory.tab')}
        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${activePane === 'sessions' ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onFocus={() => {
          preloadIntent('sessions')
        }}
        onMouseEnter={() => {
          preloadIntent('sessions')
        }}
        onMouseLeave={cancelPreloadIntent}
        onBlur={cancelPreloadIntent}
        onClick={() => selectPane('sessions')}
      >
        <History className="h-3.5 w-3.5" />
        <span className="app-route-card__label">{t('agentHistory.tab')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activePane === 'requirements'}
        title={t('requirement.tab')}
        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${activePane === 'requirements' ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onFocus={() => {
          preloadIntent('requirements')
        }}
        onMouseEnter={() => {
          preloadIntent('requirements')
        }}
        onMouseLeave={cancelPreloadIntent}
        onBlur={cancelPreloadIntent}
        onClick={() => selectPane('requirements')}
      >
        <ListChecks className="h-3.5 w-3.5" />
        <span className="app-route-card__label">{t('requirement.tab')}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activePane === 'agent'}
        title={t('localAgent.tab')}
        className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${activePane === 'agent' ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onFocus={() => {
          preloadIntent('agent')
        }}
        onMouseEnter={() => {
          preloadIntent('agent')
        }}
        onMouseLeave={cancelPreloadIntent}
        onBlur={cancelPreloadIntent}
        onClick={() => selectPane('agent')}
      >
        <BotMessageSquare className="h-3.5 w-3.5" />
        <span className="app-route-card__label">{t('localAgent.tab')}</span>
      </button>
    </div>
  )
}
