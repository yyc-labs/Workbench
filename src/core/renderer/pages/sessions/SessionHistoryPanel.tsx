import { ArrowLeftRight, ChevronDown, Globe, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentHistorySearchResult } from '../../../shared/types/agentHistory'
import { AGENT_HISTORY_AGENTS, type AgentHistoryAgent, type AgentHistoryIssue, type AgentHistorySearchHit, type AgentHistorySessionView } from '../../../shared/types/agentHistory'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import type { AgentHistoryRenderMode } from '../../../shared/types/agentHistoryRendering'
import { DEFAULT_AGENT_HISTORY_TAG_RULES } from '../../../shared/types/agentHistoryRendering'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { Tooltip } from '../../components/ui/tooltip'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarRailButton } from '../../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { useI18n } from '../../i18n'
import { createCustomAgentHistoryRule, loadAgentHistoryRenderingConfig, saveAgentHistoryRenderingConfig } from '../../lib/agentHistoryRendering'
import { GlobalSearchCard } from './GlobalSearchCard'
import { HandoffRecordsCard } from './HandoffRecordsCard'
import { SessionDetailPane } from './SessionDetailPane'
import { SessionRow } from './SessionRow'
import { ToolbarPopover } from './ToolbarPopover'
import { sessionAgentIcon } from './sessionAgentMeta'

const PAGE_SIZE = 200
/** 会话列表列默认宽度（px）；窄于此断点时列表/详情退化为单列覆盖。 */
const SESSIONS_LIST_DEFAULT_WIDTH = 400
const SESSIONS_SPLIT_QUERY = '(max-width: 1023px)'

type AgentFilter = 'all' | string
type ToolbarPanel = 'rendering' | 'handoffs' | 'global' | null

interface SessionHistoryPanelProps {
  projectId: string
  projectPath: string
  headerCollapsed?: boolean
  projectName?: string
  headerTabs?: ReactNode
  /** Cross-project jump target from global search: select once loaded. */
  focusSessionKey?: string | null
  /** Enabled providers map for cross-project hit labels. */
  projectNames?: Map<string, string>
  onOpenProjectSession?: (projectId: string, sessionKey: string) => void
}

export function SessionHistoryPanel({ projectId, projectPath, headerCollapsed = false, projectName, headerTabs, focusSessionKey, projectNames, onOpenProjectSession }: SessionHistoryPanelProps) {
  const { t, locale, formatDateTime } = useI18n()
  const [agentFilter, setAgentFilter] = useState<AgentFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [sessions, setSessions] = useState<AgentHistorySessionView[]>([])
  const [issues, setIssues] = useState<AgentHistoryIssue[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [isPartial, setIsPartial] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadingMore, setLoadingMore] = useState(false)
  const [issuesOpen, setIssuesOpen] = useState(false)
  const [hasRemoteUpdate, setHasRemoteUpdate] = useState(false)
  const [scannedAt, setScannedAt] = useState<string | null>(null)
  const [providers, setProviders] = useState<AgentHistoryProviderInfo[]>([])
  const [awaitingHandoffs, setAwaitingHandoffs] = useState(0)
  const [fulltextHits, setFulltextHits] = useState<AgentHistorySearchHit[] | null>(null)
  const [fulltextDegraded, setFulltextDegraded] = useState(false)
  const [fulltextCoverage, setFulltextCoverage] = useState<AgentHistorySearchResult['coverage'] | null>(null)
  const [activePanel, setActivePanel] = useState<ToolbarPanel>(null)
  const [renderingConfig, setRenderingConfig] = useState(loadAgentHistoryRenderingConfig)
  const [customTagName, setCustomTagName] = useState('')
  const [customTagMode, setCustomTagMode] = useState<AgentHistoryRenderMode>('collapsible')
  const requestSeqRef = useRef(0)
  const renderingAnchorRef = useRef<HTMLButtonElement | null>(null)
  const handoffsAnchorRef = useRef<HTMLButtonElement | null>(null)
  const globalAnchorRef = useRef<HTMLButtonElement | null>(null)
  const listGridRef = useRef<HTMLDivElement | null>(null)
  const [isNarrowViewport, setIsNarrowViewport] = useState(() => window.matchMedia(SESSIONS_SPLIT_QUERY).matches)
  const { collapsed: isListCollapsed, setCollapsed: setIsListCollapsed, width: listWidth, isResizing: isListResizing, railWidth, startResize } = useProjectSidebar({ pane: 'sessions', defaultWidth: SESSIONS_LIST_DEFAULT_WIDTH, minWidth: 300, maxWidth: 560, minRestWidth: 480 })

  useEffect(() => {
    const media = window.matchMedia(SESSIONS_SPLIT_QUERY)
    const syncViewport = () => setIsNarrowViewport(media.matches)
    syncViewport()
    media.addEventListener('change', syncViewport)
    return () => media.removeEventListener('change', syncViewport)
  }, [])

  const agent = agentFilter === 'all' ? undefined : agentFilter

  const loadProviders = useCallback(async () => {
    try {
      const result = await window.electronAPI.listAgentHistoryProviders()
      setProviders(result.filter((provider) => provider.enabled))
    } catch {
      setProviders([])
    }
  }, [])

  const loadHandoffBadge = useCallback(async () => {
    try {
      const records = await window.electronAPI.listAgentHistoryHandoffs()
      setAwaitingHandoffs(records.filter((record) => (record.sourceProjectId === projectId || record.targetProjectId === projectId) && (record.status === 'pending' || record.status === 'delivered' || record.status === 'loaded')).length)
    } catch {
      setAwaitingHandoffs(0)
    }
  }, [projectId])

  const loadFirstPage = useCallback(async () => {
    const seq = ++requestSeqRef.current
    setStatus('loading')
    try {
      const result = await window.electronAPI.listAgentHistorySessions({ projectId, limit: PAGE_SIZE, ...(agent ? { agent: agent as AgentHistoryAgent } : {}) })
      if (seq !== requestSeqRef.current) return
      setSessions(result.sessions)
      setIssues(result.issues)
      setHasMore(result.hasMore)
      setNextCursor(result.nextCursor)
      setIsPartial(result.isPartial)
      setScannedAt(result.scannedAt)
      setHasRemoteUpdate(false)
      setStatus('ready')
    } catch {
      if (seq !== requestSeqRef.current) return
      setStatus('error')
    }
  }, [projectId, agent])

  useEffect(() => {
    void loadFirstPage()
  }, [loadFirstPage])

  useEffect(() => {
    void loadProviders()
    void loadHandoffBadge()
  }, [loadProviders, loadHandoffBadge])

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return
    const seq = requestSeqRef.current
    setLoadingMore(true)
    try {
      const result = await window.electronAPI.listAgentHistorySessions({ projectId, limit: PAGE_SIZE, ...(agent ? { agent: agent as AgentHistoryAgent } : {}), cursor: nextCursor })
      if (seq !== requestSeqRef.current) return
      setSessions((prev) => [...prev, ...result.sessions])
      setIssues(result.issues)
      setHasMore(result.hasMore)
      setNextCursor(result.nextCursor)
      setIsPartial(result.isPartial)
      setScannedAt(result.scannedAt)
    } catch {
      if (seq !== requestSeqRef.current) return
      setHasMore(false)
      setNextCursor(null)
    } finally {
      if (seq === requestSeqRef.current) setLoadingMore(false)
    }
  }

  // Watcher lifecycle — subscribe while the page is open; change events only
  // badge the list (克制原则: no auto-reordering, user refreshes).
  useEffect(() => {
    let disposed = false
    void window.electronAPI.watchAgentHistory({ projectId, sessionKey: '' })
    const unsubscribe = window.electronAPI.onAgentHistoryChanged((data) => {
      if (!disposed && data.projectId === projectId) setHasRemoteUpdate(true)
    })
    return () => {
      disposed = true
      unsubscribe()
      void window.electronAPI.unwatchAgentHistory({ projectId, sessionKey: '' })
    }
  }, [projectId])

  // ≥3-char queries run server-side FTS (full text, one hit per session);
  // shorter queries keep the instant local filter.
  useEffect(() => {
    const query = searchQuery.trim()
    if (query.length < 3) {
      setFulltextHits(null)
      setFulltextDegraded(false)
      setFulltextCoverage(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.electronAPI
        .searchAgentHistory({ projectId, query, limit: 200 })
        .then((result) => {
          if (cancelled) return
          setFulltextHits(result.hits)
          setFulltextDegraded(result.degraded === 'short-query-metadata-only')
          setFulltextCoverage(result.coverage)
        })
        .catch(() => {
          if (!cancelled) setFulltextHits(null)
        })
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [projectId, searchQuery])

  const filteredSessions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return sessions
    if (fulltextHits !== null) {
      const rankBy = new Map(fulltextHits.map((hit, index) => [hit.sessionKey, index]))
      return sessions
        .filter((session) => rankBy.has(session.sessionKey) || [session.title, session.sessionId, session.model, session.branch].filter(Boolean).join('\n').toLowerCase().includes(query))
        .sort((a, b) => (rankBy.get(a.sessionKey) ?? Number.MAX_SAFE_INTEGER) - (rankBy.get(b.sessionKey) ?? Number.MAX_SAFE_INTEGER))
    }
    return sessions.filter((session) => {
      const haystack = [session.title, session.sessionId, session.model, session.branch, ...session.previewMessages.map((message) => message.text)].filter(Boolean).join('\n').toLowerCase()
      return haystack.includes(query)
    })
  }, [sessions, searchQuery, fulltextHits])

  const snippetByKey = useMemo(() => {
    if (fulltextHits === null) return null
    const map = new Map<string, string[]>()
    for (const hit of fulltextHits) {
      if (hit.snippets.length > 0) map.set(hit.sessionKey, hit.snippets)
    }
    return map
  }, [fulltextHits])

  const selectedSession = useMemo(() => sessions.find((session) => session.sessionKey === selectedKey) ?? null, [sessions, selectedKey])

  // Global-search jump: once the target session is loaded, select it (one-shot per key).
  const appliedFocusRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusSessionKey || appliedFocusRef.current === focusSessionKey) return
    if (sessions.some((session) => session.sessionKey === focusSessionKey)) {
      setSelectedKey(focusSessionKey)
      appliedFocusRef.current = focusSessionKey
    }
  }, [focusSessionKey, sessions])

  const dateGroups = useMemo(() => {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const dayMs = 24 * 60 * 60 * 1000
    const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
    const fullDate = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' })
    const groups: { label: string; sessions: AgentHistorySessionView[] }[] = []
    for (const session of filteredSessions) {
      const time = new Date(session.updatedAt).getTime()
      if (Number.isNaN(time)) {
        groups.push({ label: t('agentHistory.dateGroup.earlier'), sessions: [session] })
        continue
      }
      const dayDelta = Math.floor((startOfToday.getTime() - new Date(session.updatedAt).setHours(0, 0, 0, 0)) / dayMs)
      const label = dayDelta <= 0 ? t('agentHistory.dateGroup.today') : dayDelta === 1 ? t('agentHistory.dateGroup.yesterday') : new Date(session.updatedAt).getFullYear() === startOfToday.getFullYear() ? monthDay.format(time) : fullDate.format(time)
      const last = groups[groups.length - 1]
      if (last && last.label === label) last.sessions.push(session)
      else groups.push({ label, sessions: [session] })
    }
    return groups
  }, [filteredSessions, locale, t])

  const issueLabels = issues.map((issue) => ({
    key: `${issue.agent}:${issue.code}`,
    agent: issue.agent,
    text: t(`agentHistory.issueCodes.${issue.code}` as const),
  }))

  const updateRenderingConfig = (nextConfig: typeof renderingConfig) => {
    setRenderingConfig(nextConfig)
    saveAgentHistoryRenderingConfig(nextConfig)
  }

  const addCustomTagRule = () => {
    const rule = createCustomAgentHistoryRule(customTagName, customTagMode)
    if (!rule || renderingConfig.customRules.some((item) => item.tagNames.some((tagName) => tagName.toLowerCase() === rule.tagNames[0].toLowerCase()))) return
    updateRenderingConfig({ customRules: [...renderingConfig.customRules, rule] })
    setCustomTagName('')
  }

  const renderModeOptions = [
    { value: 'collapsible', label: t('agentHistory.rendering.modeCollapsible') },
    { value: 'inline', label: t('agentHistory.rendering.modeInline') },
    { value: 'image', label: t('agentHistory.rendering.modeImage') },
    { value: 'hidden', label: t('agentHistory.rendering.modeHidden') },
  ]

  const updateTagMode = (ruleId: string, tagName: string, mode: AgentHistoryRenderMode) => {
    const defaultRule = DEFAULT_AGENT_HISTORY_TAG_RULES.find((rule) => rule.id === ruleId)
    if (defaultRule) {
      const overrideId = `override:${tagName.toLowerCase()}`
      const overrides = renderingConfig.customRules.filter((rule) => rule.id !== overrideId)
      updateRenderingConfig({ customRules: [...overrides, { ...defaultRule, id: overrideId, tagNames: [tagName], mode }] })
      return
    }
    updateRenderingConfig({ customRules: renderingConfig.customRules.map((rule) => (rule.id === ruleId ? { ...rule, mode } : rule)) })
  }

  const agentOptions = [{ value: 'all', label: t('agentHistory.filterAll') }, ...AGENT_HISTORY_AGENTS.map((agentId) => ({ value: agentId, label: agentId })), ...providers.filter((provider) => !provider.builtin).map((provider) => ({ value: provider.id, label: provider.name }))]

  const toolbarButtonClass = (active: boolean) =>
    `quiet-control relative inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)] ${active ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : ''}`

  const listGridStyle = isNarrowViewport ? undefined : isListCollapsed ? { gridTemplateColumns: `${railWidth}px minmax(0,1fr)` } : listWidth ? { gridTemplateColumns: `${listWidth}px minmax(0,1fr)` } : undefined
  const startListResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    const grid = listGridRef.current
    if (!grid) return
    startResize(event, {
      measure: () => {
        const track = window.getComputedStyle(grid).gridTemplateColumns.split(' ')[0]
        const parsed = Number.parseFloat(track)
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
      },
      apply: (width) => {
        grid.style.gridTemplateColumns = `${width}px minmax(0,1fr)`
      },
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-[18px] border border-[color:var(--color-border)]/70 bg-[color:var(--color-card)]/55 p-2 shadow-[0_8px_30px_rgb(15_23_42/0.035)]">
        {headerCollapsed && (
          <div className="flex min-w-0 items-center gap-2.5">
            <p className="max-w-[140px] truncate text-sm font-medium text-[color:var(--color-foreground)]" title={projectName ?? projectPath}>
              {projectName ?? projectPath}
            </p>
            {headerTabs}
          </div>
        )}
        <div className="relative min-w-[200px] flex-1 sm:max-w-[320px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
          <Input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder={t('agentHistory.searchPlaceholder')} textSize="xs" className="quiet-control h-8 rounded-full border-0 pl-9 pr-3 text-[color:var(--color-foreground)] placeholder:text-[color:var(--color-muted-foreground)]" />
        </div>
        <Select ariaLabel={t('agentHistory.filterAll')} value={agentFilter} textSize="xs" className="min-w-[112px]" triggerClassName="quiet-control h-8 rounded-full px-3" options={agentOptions} onChange={(value) => setAgentFilter(value as AgentFilter)} />
        <div className="flex-1" />
        <Tooltip content={t('agentHistory.globalSearch.title')}>
          <button ref={globalAnchorRef} type="button" className={toolbarButtonClass(activePanel === 'global')} onClick={() => setActivePanel((panel) => (panel === 'global' ? null : 'global'))} aria-expanded={activePanel === 'global'}>
            <Globe className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </Tooltip>
        <Tooltip content={t('agentHistory.handoffRecords.title')}>
          <button ref={handoffsAnchorRef} type="button" className={toolbarButtonClass(activePanel === 'handoffs')} onClick={() => setActivePanel((panel) => (panel === 'handoffs' ? null : 'handoffs'))} aria-expanded={activePanel === 'handoffs'}>
            <ArrowLeftRight className="h-4 w-4" strokeWidth={1.8} />
            {awaitingHandoffs > 0 && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />}
          </button>
        </Tooltip>
        <Tooltip content={t('agentHistory.rendering.configure')}>
          <button ref={renderingAnchorRef} type="button" className={toolbarButtonClass(activePanel === 'rendering')} onClick={() => setActivePanel((panel) => (panel === 'rendering' ? null : 'rendering'))} aria-expanded={activePanel === 'rendering'}>
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </Tooltip>
        <Tooltip content={hasRemoteUpdate ? t('agentHistory.remoteUpdate') : scannedAt ? t('agentHistory.lastScan', { time: formatDateTime(scannedAt) }) : undefined}>
          <button
            type="button"
            className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
            onClick={() => {
              void loadFirstPage()
              void loadHandoffBadge()
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${status === 'loading' ? 'animate-spin' : ''}`} />
            {hasRemoteUpdate ? <span className="text-[color:var(--color-foreground)]">{t('agentHistory.remoteUpdate')}</span> : status === 'loading' ? t('agentHistory.refreshing') : t('agentHistory.refresh')}
          </button>
        </Tooltip>
      </div>

      {((searchQuery.trim().length >= 3 && fulltextCoverage?.status === 'partial') || (searchQuery.trim().length >= 3 && fulltextDegraded)) && (
        <p className="px-1 text-[11px] text-[color:var(--color-muted-foreground)]/75">
          {fulltextCoverage?.status === 'partial' ? t('agentHistory.fulltextCoveragePartial') : ''} {fulltextDegraded ? t('agentHistory.shortQueryMetadataOnly') : ''}
        </p>
      )}

      {isPartial && <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-muted)]/40 px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.partialWarning')}</div>}

      {issueLabels.length > 0 && (
        <div className="rounded-lg border border-[color:var(--color-border)] px-3 py-1.5 text-xs">
          <button type="button" className="flex w-full items-center justify-between gap-2 text-left text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" aria-expanded={issuesOpen} onClick={() => setIssuesOpen((prev) => !prev)}>
            <span>{t('agentHistory.issuesTitle', { count: issueLabels.length })}</span>
            <ChevronDown className={`h-3 w-3 transition-transform ${issuesOpen ? 'rotate-180' : ''}`} />
          </button>
          {issuesOpen && (
            <ul className="mt-1.5 flex flex-col gap-1">
              {issueLabels.map((issue) => (
                <li key={issue.key} className="text-[color:var(--color-muted-foreground)]">
                  <span className="mr-1.5 font-medium">{issue.agent}</span>
                  {issue.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div ref={listGridRef} className="relative grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[400px_minmax(0,1fr)]" style={listGridStyle}>
        {!isNarrowViewport && isListCollapsed ? (
          <CollapsedSidebarRail expandLabel={t('sidebar.expand')} onExpand={() => setIsListCollapsed(false)}>
            {filteredSessions.slice(0, 8).map((session) => {
              const RowIcon = sessionAgentIcon(session.agent, providers)
              return (
                <SidebarRailItem
                  key={session.sessionKey}
                  label={session.title ?? session.sessionId ?? t('agentHistory.untitled')}
                  active={session.sessionKey === selectedKey}
                  onClick={() => {
                    setIsListCollapsed(false)
                    setSelectedKey(session.sessionKey)
                  }}
                >
                  <RowIcon className="h-3.5 w-3.5" strokeWidth={1.8} />
                </SidebarRailItem>
              )
            })}
          </CollapsedSidebarRail>
        ) : (
          <div className="relative flex min-h-0 min-w-0 flex-col">
            <section className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)]/75 bg-[color:var(--color-muted)]/25">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--color-border)]/60 px-4 py-2.5">
                <p className="text-[13px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.tab')}</p>
                <p className="min-w-0 truncate text-[11px] text-[color:var(--color-muted-foreground)]/80">{filteredSessions.length !== sessions.length ? `${filteredSessions.length}/${sessions.length}` : sessions.length}</p>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto py-1">
                {status === 'loading' && (
                  <div className="flex h-32 items-center justify-center gap-2 text-sm text-[color:var(--color-muted-foreground)]">
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    {t('agentHistory.loading')}
                  </div>
                )}
                {status === 'error' && (
                  <div className="flex h-32 flex-col items-center justify-center gap-3 text-sm text-[color:var(--color-muted-foreground)]">
                    <span>{t('agentHistory.error')}</span>
                    <button
                      type="button"
                      className="quiet-control rounded-full px-3 py-1 text-xs text-[color:var(--color-foreground)]"
                      onClick={() => {
                        void loadFirstPage()
                      }}
                    >
                      {t('agentHistory.refresh')}
                    </button>
                  </div>
                )}
                {status === 'ready' && filteredSessions.length === 0 && <div className="flex h-32 items-center justify-center px-4 text-center text-sm text-[color:var(--color-muted-foreground)]">{sessions.length > 0 ? t('agentHistory.searchEmpty') : t('agentHistory.empty')}</div>}
                {status === 'ready' &&
                  dateGroups.map((group) => (
                    <div key={group.label}>
                      <p className="sticky top-0 z-[1] bg-[color:var(--color-muted)]/85 px-5 py-1 text-[11px] font-medium text-[color:var(--color-muted-foreground)] backdrop-blur-sm">{group.label}</p>
                      <ul className="flex flex-col">
                        {group.sessions.map((session) => (
                          <SessionRow key={session.sessionKey} session={session} selected={session.sessionKey === selectedKey} snippets={snippetByKey?.get(session.sessionKey)} providers={providers} onSelect={() => setSelectedKey(session.sessionKey)} />
                        ))}
                      </ul>
                    </div>
                  ))}
                {status === 'ready' && hasMore && (
                  <div className="mt-3 flex justify-center">
                    <button
                      type="button"
                      className="quiet-control rounded-full px-4 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
                      disabled={loadingMore}
                      onClick={() => {
                        void handleLoadMore()
                      }}
                    >
                      {loadingMore ? t('agentHistory.loadingMore') : t('agentHistory.loadMore')} <ChevronDown className="ml-1 inline h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            </section>
            {!isNarrowViewport && (
              <SidebarRailButton side="left" collapsed={false} onClick={() => setIsListCollapsed(true)} onLongPress={startListResize} resizing={isListResizing} longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS} className="absolute -right-4 top-1/2 z-20 -translate-y-1/2" ariaLabel={t('sidebar.collapse')} />
            )}
          </div>
        )}
        <section
          className={`min-h-0 min-w-0 flex-col overflow-hidden rounded-[22px] border border-[color:var(--color-border)]/75 bg-[color:var(--color-card)] shadow-[0_10px_35px_rgb(15_23_42/0.04)] lg:relative lg:flex lg:flex-1 ${selectedSession ? 'flex max-lg:absolute max-lg:inset-0 max-lg:z-20 max-lg:shadow-[var(--shadow-popover)]' : 'flex max-lg:hidden'}`}
        >
          {selectedSession ? (
            <SessionDetailPane key={selectedSession.sessionKey} projectId={projectId} projectPath={projectPath} renderingConfig={renderingConfig} session={selectedSession} providers={providers} onBack={() => setSelectedKey(null)} onHandoffCreated={() => void loadHandoffBadge()} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-[color:var(--color-muted-foreground)]">
              <Search className="h-6 w-6 opacity-30" strokeWidth={1.4} />
              {t('agentHistory.selectHint')}
            </div>
          )}
        </section>
      </div>

      <ToolbarPopover open={activePanel === 'rendering'} onClose={() => setActivePanel(null)} anchorRef={renderingAnchorRef} width={400} align="end">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <p className="text-[13px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.rendering.title')}</p>
          <p className="mt-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('agentHistory.rendering.description')}</p>
          <div className="mt-3 space-y-1">
            {DEFAULT_AGENT_HISTORY_TAG_RULES.flatMap((rule) =>
              rule.tagNames.map((tagName) => {
                const override = renderingConfig.customRules.find((item) => item.id === `override:${tagName.toLowerCase()}`)
                const mode = override?.mode ?? rule.mode
                return (
                  <label key={tagName} className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[11px] hover:bg-[color:var(--color-accent)]/60">
                    <code className="min-w-0 truncate text-[color:var(--color-muted-foreground)]">{`<${tagName}>`}</code>
                    <Select ariaLabel={t('agentHistory.rendering.ruleMode', { tag: tagName })} value={mode} textSize={11} className="w-[112px] shrink-0" triggerClassName="h-7 rounded-md px-2" options={renderModeOptions} onChange={(value) => updateTagMode(rule.id, tagName, value as AgentHistoryRenderMode)} />
                  </label>
                )
              }),
            )}
            {renderingConfig.customRules
              .filter((rule) => !rule.id.startsWith('override:'))
              .map((rule) => (
                <label key={rule.id} className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[11px] hover:bg-[color:var(--color-accent)]/60">
                  <code className="min-w-0 truncate text-[color:var(--color-muted-foreground)]">{`<${rule.tagNames[0]}>`}</code>
                  <Select
                    ariaLabel={t('agentHistory.rendering.ruleMode', { tag: rule.tagNames[0] })}
                    value={rule.mode}
                    textSize={11}
                    className="w-[112px] shrink-0"
                    triggerClassName="h-7 rounded-md px-2"
                    options={renderModeOptions}
                    onChange={(value) => updateTagMode(rule.id, rule.tagNames[0], value as AgentHistoryRenderMode)}
                  />
                </label>
              ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Input
              value={customTagName}
              onChange={(event) => setCustomTagName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addCustomTagRule()
              }}
              placeholder={t('agentHistory.rendering.tagPlaceholder')}
              textSize="xs"
              className="quiet-control h-8 min-w-[160px] flex-1 rounded-lg border-0"
            />
            <Select
              ariaLabel={t('agentHistory.rendering.ruleMode', { tag: customTagName || t('agentHistory.rendering.tagPlaceholder') })}
              value={customTagMode}
              textSize="xs"
              className="w-[112px] shrink-0"
              triggerClassName="h-8 rounded-lg px-2"
              options={renderModeOptions}
              onChange={(value) => setCustomTagMode(value as AgentHistoryRenderMode)}
            />
            <button type="button" className="quiet-control rounded-lg px-3 text-xs text-[color:var(--color-foreground)]" onClick={addCustomTagRule}>
              {t('agentHistory.rendering.add')}
            </button>
          </div>
          {renderingConfig.customRules.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {renderingConfig.customRules.map((rule) => (
                <span key={rule.id} className="inline-flex items-center gap-1 rounded-full bg-[color:var(--color-accent)] px-2 py-1 text-[11px] text-[color:var(--color-muted-foreground)]">
                  {`<${rule.tagNames[0]}>`}
                  <button type="button" className="ml-1 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]" onClick={() => updateRenderingConfig({ customRules: renderingConfig.customRules.filter((item) => item.id !== rule.id) })}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </ToolbarPopover>

      <ToolbarPopover open={activePanel === 'handoffs'} onClose={() => setActivePanel(null)} anchorRef={handoffsAnchorRef} width={420} align="end">
        <HandoffRecordsCard projectId={projectId} />
      </ToolbarPopover>

      <ToolbarPopover open={activePanel === 'global'} onClose={() => setActivePanel(null)} anchorRef={globalAnchorRef} width={460} align="end">
        <GlobalSearchCard
          projectNames={projectNames ?? new Map()}
          currentProjectId={projectId}
          onOpenResult={(targetProjectId, sessionKey) => {
            setActivePanel(null)
            onOpenProjectSession?.(targetProjectId, sessionKey)
          }}
        />
      </ToolbarPopover>
    </div>
  )
}
