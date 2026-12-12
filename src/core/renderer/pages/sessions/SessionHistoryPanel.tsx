import { ChevronDown, History, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentHistorySearchResult } from '../../../shared/types/agentHistory'
import { AGENT_HISTORY_AGENTS, type AgentHistoryAgent, type AgentHistoryIssue, type AgentHistorySearchHit, type AgentHistorySessionView } from '../../../shared/types/agentHistory'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import type { AgentHistoryRenderMode } from '../../../shared/types/agentHistoryRendering'
import { DEFAULT_AGENT_HISTORY_TAG_RULES } from '../../../shared/types/agentHistoryRendering'
import { CollapsedSidebarCard } from '../../components/project-sidebar/CollapsedSidebarCard'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { SidebarRailButton } from '../../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { useComponentGapFlush } from '../../hooks/useComponentGapFlush'
import { useI18n } from '../../i18n'
import { createCustomAgentHistoryRule, loadAgentHistoryRenderingConfig, saveAgentHistoryRenderingConfig } from '../../lib/agentHistoryRendering'
import { copyTextToClipboard } from '../code/code.clipboard'
import { GlobalSearchCard } from './GlobalSearchCard'
import { HandoffDialog } from './HandoffDialog'
import { SessionActionRail } from './SessionActionRail'
import { SessionDetailPane } from './SessionDetailPane'
import { SessionHeaderControls, type SessionToolbarPanel } from './SessionHeaderControls'
import { SessionRow } from './SessionRow'
import { sessionAgentIcon } from './sessionAgentMeta'
import { ToolbarPopover } from './ToolbarPopover'

const PAGE_SIZE = 200
/** 会话列表列默认宽度（px）；窄于此断点时列表/详情退化为单列覆盖。 */
const SESSIONS_LIST_DEFAULT_WIDTH = 400
const SESSIONS_SPLIT_QUERY = '(max-width: 1023px)'

/** 每个项目记住「最后看的那条会话」的键前缀；存 sessionKey（缓存主键，跨扫描稳定；sessionId 可能为 null）。 */
const LAST_SESSION_KEY_PREFIX = 'app:sessions-last-session-'
/** 按需补页的闸：深分页项目也别一次拉穿。 */
const STALE_LOAD_MAX_PAGES = 5

function lastSessionKey(projectId: string): string {
  return `${LAST_SESSION_KEY_PREFIX}${projectId}`
}

function readLastSessionKey(projectId: string): string | null {
  try {
    return window.localStorage.getItem(lastSessionKey(projectId))
  } catch {
    return null
  }
}

function writeLastSessionKey(projectId: string, sessionKey: string) {
  try {
    window.localStorage.setItem(lastSessionKey(projectId), sessionKey)
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

function clearLastSessionKey(projectId: string) {
  try {
    window.localStorage.removeItem(lastSessionKey(projectId))
  } catch {
    // 隐私模式等场景下不可写，记忆失效是可接受的降级
  }
}

type AgentFilter = 'all' | string

interface SessionHistoryPanelProps {
  projectId: string
  projectPath: string
  /** Cross-project jump target from global search: select once loaded. */
  focusSessionKey?: string | null
  /** Enabled providers map for cross-project hit labels. */
  projectNames?: Map<string, string>
  onOpenProjectSession?: (projectId: string, sessionKey: string) => void
}

export function SessionHistoryPanel({ projectId, projectPath, focusSessionKey, projectNames, onOpenProjectSession }: SessionHistoryPanelProps) {
  const { t, locale } = useI18n()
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
  const [activePanel, setActivePanel] = useState<SessionToolbarPanel | null>(null)
  const [renderingConfig, setRenderingConfig] = useState(loadAgentHistoryRenderingConfig)
  const [customTagName, setCustomTagName] = useState('')
  const [customTagMode, setCustomTagMode] = useState<AgentHistoryRenderMode>('collapsible')
  const requestSeqRef = useRef(0)
  // 首屏没命中的「最后看的会话」：留在横幅里等用户点，而不是自动翻整页列表。
  const [staleLastKey, setStaleLastKey] = useState<string | null>(null)
  const [staleLoading, setStaleLoading] = useState(false)
  const restoreTriedForRef = useRef<string | null>(null)
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const renderingAnchorRef = useRef<HTMLButtonElement | null>(null)
  const globalAnchorRef = useRef<HTMLButtonElement | null>(null)
  const listGridRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [isNarrowViewport, setIsNarrowViewport] = useState(() => window.matchMedia(SESSIONS_SPLIT_QUERY).matches)
  const { collapsed: isListCollapsed, setCollapsed: setIsListCollapsed, width: listWidth, isResizing: isListResizing, railWidth, startResize } = useProjectSidebar({ pane: 'sessions', defaultWidth: SESSIONS_LIST_DEFAULT_WIDTH, minWidth: 300, maxWidth: 560, minRestWidth: 480 })
  const isFlushLayout = useComponentGapFlush()
  // 折叠轨卡片锚点：卡片按触发按钮的视口矩形定位（与 code 页文件树卡同款）。
  const [listCardAnchor, setListCardAnchor] = useState<HTMLElement | null>(null)
  const toggleListCard = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setListCardAnchor((current) => (current === anchor ? null : anchor))
  }, [])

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

  // 会话动作（转交/复制路径/复制转交内容/打开文件夹）由右侧操作列承载，状态放在面板层。
  const [handoffOpen, setHandoffOpen] = useState(false)
  const handoffAnchorRef = useRef<HTMLButtonElement | null>(null)
  const handoffWorkingRef = useRef(false)
  const [copyPathState, setCopyPathState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [copyHandoffState, setCopyHandoffState] = useState<'idle' | 'working' | 'copied' | 'failed'>('idle')

  // 打包进行中不响应外点/Esc/重复打开（ModalShell 的 dismissible 语义在卡片链路上手动接线）。
  const handleHandoffWorkingChange = useCallback((working: boolean) => {
    handoffWorkingRef.current = working
  }, [])
  const handoffCanDismiss = useCallback(() => !handoffWorkingRef.current, [])
  const openHandoffCard = useCallback(() => {
    if (!handoffCanDismiss()) return
    setHandoffOpen(true)
  }, [handoffCanDismiss])

  // 切到别的会话时收起，避免卡片停留在旧会话的上下文里（ref 比对，只在真正换会话时关一次）。
  const handoffSessionRef = useRef<string | null>(null)
  useEffect(() => {
    const key = selectedSession?.sessionKey ?? null
    if (handoffSessionRef.current !== key) {
      handoffSessionRef.current = key
      setHandoffOpen(false)
    }
  }, [selectedSession?.sessionKey])

  const resolveSessionPath = useCallback(
    async (sessionKey: string) => {
      try {
        const result = await window.electronAPI.resolveAgentHistorySessionPath({ projectId, sessionKey })
        return result.ok ? result.filePath : null
      } catch {
        return null
      }
    },
    [projectId],
  )

  const handleCopyPath = useCallback(async () => {
    if (!selectedSession) return
    const filePath = await resolveSessionPath(selectedSession.sessionKey)
    let copied = false
    if (filePath) {
      try {
        await navigator.clipboard.writeText(filePath)
        copied = true
      } catch {
        copied = false
      }
    }
    setCopyPathState(copied ? 'copied' : 'failed')
    setTimeout(() => setCopyPathState('idle'), 1500)
  }, [resolveSessionPath, selectedSession])

  // 手动转交：打包当前会话 + 落 manual 记录 + 复制加载提示，全程不碰运行时——给只有桌面端的智能体用。
  // variant 只决定包内容：digest = 8KB 摘要，full = 完整会话正文；剪贴板里始终是同一段加载提示。
  const handleCopyHandoff = useCallback(
    async (variant: 'digest' | 'full') => {
      if (!selectedSession || copyHandoffState === 'working') return
      setCopyHandoffState('working')
      try {
        const response = await window.electronAPI.createAgentHistoryHandoff({
          sourceProjectId: projectId,
          sourceSessionKey: selectedSession.sessionKey,
          targetAgent: selectedSession.agent,
          targetProjectId: projectId,
          mode: 'focused',
          manual: true,
          transcript: variant,
        })
        const prompt = response.ok ? (response.record.loadPrompt ?? '') : ''
        const copied = prompt ? await copyTextToClipboard(prompt) : false
        setCopyHandoffState(copied ? 'copied' : 'failed')
        if (copied) void loadHandoffBadge()
      } catch {
        setCopyHandoffState('failed')
      }
      setTimeout(() => setCopyHandoffState('idle'), 2500)
    },
    [copyHandoffState, loadHandoffBadge, projectId, selectedSession],
  )

  const handleOpenFolder = useCallback(async () => {
    if (!selectedSession) return
    const filePath = await resolveSessionPath(selectedSession.sessionKey)
    if (!filePath) return
    try {
      await window.electronAPI.openFolder(filePath, filePath)
    } catch {
      // best effort only
    }
  }, [resolveSessionPath, selectedSession])

  // Global-search jump: once the target session is loaded, select it (one-shot per key).
  const appliedFocusRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusSessionKey || appliedFocusRef.current === focusSessionKey) return
    if (sessions.some((session) => session.sessionKey === focusSessionKey)) {
      setSelectedKey(focusSessionKey)
      appliedFocusRef.current = focusSessionKey
    }
  }, [focusSessionKey, sessions])

  // 记忆写入跟着选中走：点行、跳转、恢复三条路都覆盖到。
  useEffect(() => {
    if (selectedKey) writeLastSessionKey(projectId, selectedKey)
  }, [projectId, selectedKey])

  // 首屏恢复只做一次（按项目）：URL 带跳转目标时让路，筛选项不参与恢复。窄屏是单列覆盖式详情，自动选中等于把列表藏起来，所以不等宽了再恢复。
  useEffect(() => {
    if (status !== 'ready' || isNarrowViewport || restoreTriedForRef.current === projectId) return
    restoreTriedForRef.current = projectId
    if (focusSessionKey || selectedKey) return
    const lastKey = readLastSessionKey(projectId)
    if (!lastKey) return
    if (sessions.some((session) => session.sessionKey === lastKey)) setSelectedKey(lastKey)
    else setStaleLastKey(lastKey)
  }, [focusSessionKey, isNarrowViewport, projectId, selectedKey, sessions, status])

  // 用户自己翻到了那条，提示就该消失，而不是继续催。
  useEffect(() => {
    if (staleLastKey && sessions.some((session) => session.sessionKey === staleLastKey)) setStaleLastKey(null)
  }, [sessions, staleLastKey])

  // 选中项跟着列表走：滚动容器只在展开时挂着；行已在视口内时 nearest 不动它，不抢手动滚动的位置。
  useEffect(() => {
    if (isListCollapsed || !selectedKey || filteredSessions.length === 0) return
    const container = listScrollRef.current
    if (!container) return
    const frame = requestAnimationFrame(() => {
      container.querySelector('[aria-current="true"]')?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [filteredSessions, isListCollapsed, selectedKey])

  // 点提示才补页：按 cursor 往后翻，命中即选中；翻到底或超上限仍没有，视为已删，清掉过期记忆。
  const openStaleLastSession = async () => {
    if (!staleLastKey || staleLoading) return
    const seq = requestSeqRef.current
    setStaleLoading(true)
    try {
      const accumulated = [...sessions]
      let cursor = nextCursor
      let pages = 0
      while (!accumulated.some((session) => session.sessionKey === staleLastKey) && cursor && pages < STALE_LOAD_MAX_PAGES) {
        const result = await window.electronAPI.listAgentHistorySessions({ projectId, limit: PAGE_SIZE, ...(agent ? { agent: agent as AgentHistoryAgent } : {}), cursor })
        if (seq !== requestSeqRef.current) return
        accumulated.push(...result.sessions)
        cursor = result.nextCursor
        setHasMore(result.hasMore)
        setNextCursor(result.nextCursor)
        setIsPartial(result.isPartial)
        pages += 1
      }
      const found = accumulated.some((session) => session.sessionKey === staleLastKey)
      if (found) setSessions(accumulated)
      else clearLastSessionKey(projectId)
      setStaleLastKey(null)
      if (found) setSelectedKey(staleLastKey)
    } catch {
      clearLastSessionKey(projectId)
      setStaleLastKey(null)
    } finally {
      setStaleLoading(false)
    }
  }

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

  const togglePanel = useCallback((panel: SessionToolbarPanel) => {
    setActivePanel((prev) => (prev === panel ? null : panel))
  }, [])

  const handleRefresh = useCallback(() => {
    void loadFirstPage()
    void loadHandoffBadge()
  }, [loadFirstPage, loadHandoffBadge])

  // 悬浮卡收起时按钮随之卸载，浮层若还挂在旧锚点位置会悬空。
  const handleHeaderCardClose = useCallback(() => {
    setActivePanel(null)
  }, [])

  const isFiltering = searchQuery.trim().length > 0 || agentFilter !== 'all'

  // 操作列不再占独立网格列，改为悬浮渲染在详情面板内部右缘（见 SessionActionRail）；折叠时列表列收窄为窄轨宽度。
  const listGridStyle = isNarrowViewport ? undefined : isListCollapsed ? { gridTemplateColumns: `${railWidth}px minmax(0,1fr)` } : listWidth ? { gridTemplateColumns: `${listWidth}px minmax(0,1fr)` } : undefined
  const startListResize = (event: React.PointerEvent<HTMLElement>) => {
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

  /** 会话列表本体：展开态铺在网格里，折叠态作为轨道浮层卡片内容复用同一份渲染。 */
  const renderSessionListPanel = (variant: 'panel' | 'card') => (
    <section className={`flex min-h-0 w-full flex-1 flex-col overflow-hidden ${variant === 'card' ? 'rounded-[16px] bg-[color:var(--color-muted)]/20' : 'project-flush-side'}`}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--color-border)]/60 px-4 py-2.5">
        <p className="text-[13px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.tab')}</p>
        <div className="flex min-w-0 items-center gap-2">
          <p className="min-w-0 truncate text-[11px] text-[color:var(--color-muted-foreground)]/80">{filteredSessions.length !== sessions.length ? `${filteredSessions.length}/${sessions.length}` : sessions.length}</p>
          {/* 搜索词在头部卡片收起后仍然生效，这里给出可见的清除入口。 */}
          {isFiltering && (
            <button
              type="button"
              className="quiet-control shrink-0 rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
              onClick={() => {
                setSearchQuery('')
                setAgentFilter('all')
              }}
            >
              {t('agentHistory.clearFilter')}
            </button>
          )}
        </div>
      </div>
      <div ref={listScrollRef} className="min-h-0 flex-1 overflow-y-auto scroll-pt-8 py-1">
        {staleLastKey && !searchQuery.trim() && (
          <div className="mx-2 mb-1.5 flex items-center justify-between gap-3 rounded-[15px] bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-[11px] text-[color:var(--color-muted-foreground)]">{t('agentHistory.staleLastSession')}</span>
            <button type="button" className="quiet-control shrink-0 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)] disabled:opacity-60" disabled={staleLoading} onClick={() => void openStaleLastSession()}>
              {staleLoading ? t('agentHistory.loadingMore') : t('agentHistory.staleLastSessionAction')}
            </button>
          </div>
        )}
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
  )

  const hasStatusNotice = (searchQuery.trim().length >= 3 && (fulltextCoverage?.status === 'partial' || fulltextDegraded)) || isPartial || issueLabels.length > 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SessionHeaderControls searchQuery={searchQuery} onSearchQueryChange={setSearchQuery} activePanel={activePanel} onTogglePanel={togglePanel} globalAnchorRef={globalAnchorRef} searchInputRef={searchInputRef} renderingAnchorRef={renderingAnchorRef} onCardClose={handleHeaderCardClose} />

      {hasStatusNotice && (
        <div className="flex shrink-0 flex-col gap-3 px-6 pb-3 pt-3 sm:px-8">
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
        </div>
      )}

      <div ref={listGridRef} className={`project-flush relative grid min-h-0 flex-1 grid-cols-1 gap-[var(--component-gap)] lg:grid-cols-[400px_minmax(0,1fr)] ${isFlushLayout ? 'is-flush is-flush-gap' : ''}`} style={listGridStyle}>
        {!isNarrowViewport && isListCollapsed ? (
          <CollapsedSidebarRail expandLabel={t('common.sidebar.expand')} onExpand={() => setIsListCollapsed(false)}>
            <SidebarRailItem label={t('agentHistory.tab')} active={listCardAnchor !== null} onClick={toggleListCard}>
              <History className="h-3.5 w-3.5" strokeWidth={1.8} />
            </SidebarRailItem>
            {filteredSessions.slice(0, 8).map((session) => {
              const RowIcon = sessionAgentIcon(session.agent, providers)
              return (
                <SidebarRailItem
                  key={session.sessionKey}
                  label={session.title ?? session.sessionId ?? t('agentHistory.untitled')}
                  active={session.sessionKey === selectedKey}
                  onClick={() => {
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
            {renderSessionListPanel('panel')}
            {!isNarrowViewport &&
              (isFlushLayout ? (
                <div className="absolute inset-y-0 right-0 z-20 flex">
                  <SidebarEdgeDivider isResizing={isListResizing} onToggleCollapsed={() => setIsListCollapsed(true)} onStartResize={startListResize} />
                </div>
              ) : (
                <SidebarRailButton side="left" collapsed={false} onClick={() => setIsListCollapsed(true)} onLongPress={startListResize} resizing={isListResizing} longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS} className="absolute -right-5 top-1/2 z-20 -translate-y-1/2" ariaLabel={t('common.sidebar.collapse')} />
              ))}
          </div>
        )}
        <section className={`project-flush-main min-h-0 min-w-0 flex-col overflow-hidden lg:relative lg:flex lg:flex-1 ${selectedSession ? 'flex max-lg:absolute max-lg:inset-0 max-lg:z-20 max-lg:shadow-[var(--shadow-popover)]' : 'flex max-lg:hidden'}`}>
          {selectedSession ? (
            <SessionDetailPane key={selectedSession.sessionKey} projectId={projectId} projectPath={projectPath} renderingConfig={renderingConfig} session={selectedSession} providers={providers} onBack={() => setSelectedKey(null)} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-[color:var(--color-muted-foreground)]">
              <Search className="h-6 w-6 opacity-30" strokeWidth={1.4} />
              {t('agentHistory.selectHint')}
            </div>
          )}
          <SessionActionRail
            projectId={projectId}
            agentFilter={agentFilter}
            agentOptions={agentOptions}
            providers={providers}
            onAgentFilterChange={(value) => setAgentFilter(value as AgentFilter)}
            awaitingHandoffs={awaitingHandoffs}
            status={status}
            hasRemoteUpdate={hasRemoteUpdate}
            scannedAt={scannedAt}
            onRefresh={handleRefresh}
            handoffOpen={handoffOpen}
            onHandoffAnchor={(element) => {
              handoffAnchorRef.current = element
            }}
            selectedSessionKey={selectedSession?.sessionKey ?? null}
            sessionActions={
              selectedSession
                ? {
                    onOpenHandoff: openHandoffCard,
                    onCopyPath: () => void handleCopyPath(),
                    copyPathState,
                    onCopyHandoff: (variant) => void handleCopyHandoff(variant),
                    copyHandoffState,
                    onOpenFolder: () => void handleOpenFolder(),
                  }
                : undefined
            }
          />
        </section>
      </div>

      {listCardAnchor && isListCollapsed && !isNarrowViewport && (
        <CollapsedSidebarCard
          anchorElement={listCardAnchor}
          railWidth={railWidth}
          side="left"
          title={t('agentHistory.tab')}
          width={380}
          expandLabel={t('common.sidebar.expand')}
          onExpand={() => {
            setIsListCollapsed(false)
            setListCardAnchor(null)
          }}
          onClose={() => setListCardAnchor(null)}
        >
          {renderSessionListPanel('card')}
        </CollapsedSidebarCard>
      )}

      <ToolbarPopover placement="left-top" open={handoffOpen && Boolean(selectedSession)} onClose={() => setHandoffOpen(false)} canDismiss={handoffCanDismiss} anchorRef={handoffAnchorRef} width={420} maxHeight={620}>
        {selectedSession && (
          <HandoffDialog
            onClose={() => setHandoffOpen(false)}
            sourceAgent={selectedSession.agent}
            sourceSessionKey={selectedSession.sessionKey}
            projectId={projectId}
            onWorkingChange={handleHandoffWorkingChange}
            targetOptions={providers.filter((provider) => !provider.invalidReason).map((provider) => ({ id: provider.id, name: provider.name, autoApproveSupported: provider.autoApproveSupported, launchSupported: provider.launchSupported }))}
            onCreated={() => void loadHandoffBadge()}
          />
        )}
      </ToolbarPopover>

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
