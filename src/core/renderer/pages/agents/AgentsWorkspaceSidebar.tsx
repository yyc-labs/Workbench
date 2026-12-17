import { FolderOpen, Pin, Plus, Search, Settings, Sparkles, SquarePen } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { AgentRuntimeProtocol } from '../../../shared/agentRuntime/types'
import type { LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { sortProjectsByRecency } from '../../../shared/terminals'
import type { ProjectInfo } from '../../../shared/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { AGENT_DEMO_ENTRY_VISIBLE } from '../../lib/agentDemo'
import { agentThreadKey } from '../../lib/agentThreadKeys'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'
import { AgentHistoryList } from '../agent/AgentHistoryList'
import { AgentStatusIndicator } from '../agent/AgentStatusIndicator'
import { localAgentStatusLabelKey } from '../agent/agent.ui'
import { countQueuedSessionsByThread, countQueuedTurnsByThread } from '../agent/agentQueue'
import { AgentsSidebarSectionResizer } from './AgentsSidebarSectionResizer'
import { readAgentsSidebarExpandedProjects, readAgentsSidebarFullThreadProjects, saveAgentsSidebarExpandedProjects, saveAgentsSidebarFullThreadProjects } from './agentsSidebarProjectFold'
import { AGENTS_SIDEBAR_RECENT_HEIGHT_COMPACT_DEFAULT, AGENTS_SIDEBAR_RECENT_HEIGHT_DEFAULT } from './agentsSidebarRecentHeight'
import { useAgentsSidebarRecentHeight } from './useAgentsSidebarRecentHeight'

/** 项目展开后默认只列最近几个会话，避免一展开就把整栏顶高；其余收在「显示全部」里。 */
const PROJECT_THREAD_PREVIEW_LIMIT = 6

type AgentsWorkspaceSidebarProps = {
  /** global = 跨项目工作区；project = 单个项目 Agent 页。两者共用同一套侧栏壳与列表。 */
  mode?: 'global' | 'project'
  projects?: ProjectInfo[]
  threads: LocalAgentThreadSummary[]
  currentProjectId?: string | null
  selectedThreadId: string | null
  /** 项目行右侧的悬浮「新对话」：在该项目下开新会话。 */
  onNewChatInProject?: (projectId: string) => void
  /** 展开某个项目时同步「当前项目」，让顶部「新对话」落在用户正在看的项目下。 */
  onSelectProject?: (projectId: string) => void
  /** 右键项目行：打开该项目在首页项目卡上的右键卡片（独立工作区窗口同样可用）。 */
  onProjectContextMenu?: (project: ProjectInfo, position: { x: number; y: number }) => void
  /**
   * 项目行悬浮的「置顶」按钮：与右键卡片里的「固定项目」是同一个状态（project.pinned），
   * 置顶后按钮常显，一眼看出哪些项目被置顶，也能直接取消。
   */
  onToggleProjectPin?: (projectId: string) => void
  /** 右键会话行：卡片跟着会话所属项目走。 */
  onThreadContextMenu?: (thread: LocalAgentThreadSummary, position: { x: number; y: number }, anchor?: HTMLElement | null) => void
  onNewChat: () => void
  onOpenThread: (thread: LocalAgentThreadSummary) => void
  onOpenDemo?: () => void
  demoActive?: boolean
  demoRunning?: boolean
  onOpenSettings: () => void
  onSearch?: () => void
  /** 会话来源：把来源徽标一路传到历史列表行。 */
  sourceOf?: (thread: LocalAgentThreadSummary) => AgentRuntimeProtocol | null
  /** 窄容器（折叠轨浮层卡片）：没拖过时「最近对话」用更矮的默认高度，把空间让给项目列表；拖拽逻辑与展开态一致。 */
  compactRecent?: boolean
  /** 目录分页：点按钮按 scope 续拉一页会话元信息（全局 / 单项目）。未传则不渲染按钮（独立窗口等复用场景）。 */
  onLoadMoreSessions?: (scope: 'global' | 'project', projectId?: string) => void
}

export function AgentsWorkspaceSidebar({
  mode = 'global',
  projects = [],
  threads,
  currentProjectId = null,
  selectedThreadId,
  onNewChatInProject,
  onSelectProject,
  onProjectContextMenu,
  onToggleProjectPin,
  onThreadContextMenu,
  onNewChat,
  onOpenThread,
  onOpenDemo,
  demoActive = false,
  demoRunning = false,
  onOpenSettings,
  onSearch,
  sourceOf,
  compactRecent = false,
  onLoadMoreSessions,
}: AgentsWorkspaceSidebarProps) {
  const { t } = useI18n()
  const isGlobal = mode === 'global'

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects])
  const projectNameOf = (thread: LocalAgentThreadSummary) => {
    const project = projectById.get(thread.projectId)
    return project ? projectDisplayName(project) : null
  }
  // 全局模式顶部「新对话」落在当前项目：把目标项目直接写出来，避免用户展开别的项目后新会话仍归上次记忆的项目。
  const currentProject = currentProjectId ? projectById.get(currentProjectId) : undefined
  const newChatTargetName = isGlobal && currentProject ? projectDisplayName(currentProject) : null
  const threadsByProject = useMemo(() => {
    const map = new Map<string, LocalAgentThreadSummary[]>()
    for (const thread of threads) {
      const list = map.get(thread.projectId) ?? []
      list.push(thread)
      map.set(thread.projectId, list)
    }
    for (const list of map.values()) list.sort((a, b) => b.updatedAt - a.updatedAt)
    return map
  }, [threads])
  // 项目行各自展开/收起，可同时展开多个；不是单开互斥的手风琴。
  // 展开状态落 localStorage：重开窗口 / 切页回来沿用上次展开的项目，不用每次重新点开。
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set(readAgentsSidebarExpandedProjects()))
  const toggleProject = (projectId: string) => {
    const next = new Set(expandedProjects)
    if (next.has(projectId)) next.delete(projectId)
    else next.add(projectId)
    setExpandedProjects(next)
    saveAgentsSidebarExpandedProjects(next)
  }
  // 展开项目里「显示全部会话」的项目；默认每个项目只露预览条数，开合状态同样持久化。
  const [fullThreadProjects, setFullThreadProjects] = useState<Set<string>>(() => new Set(readAgentsSidebarFullThreadProjects()))
  const toggleFullThreads = (projectId: string) => {
    const next = new Set(fullThreadProjects)
    if (next.has(projectId)) next.delete(projectId)
    else next.add(projectId)
    setFullThreadProjects(next)
    saveAgentsSidebarFullThreadProjects(next)
  }

  // 与「最近项目」卡片同一口径：按最近打开倒序；默认就平铺全部项目。
  const sortedProjects = useMemo(() => sortProjectsByRecency(projects), [projects])
  // 排队条数：项目级 native 队列已加载时按 run 计（同一会话可排多条），否则按会话元信息兜底。
  const nativeQueueByProject = useAppStore((s) => s.agentRuntimeNativeQueue)
  const runtimeSessions = useAppStore((s) => s.agentRuntimeSessions)
  const snapshots = useAppStore((s) => s.agentRuntimeSnapshots)
  const queuedSessions = useMemo(() => countQueuedSessionsByThread(runtimeSessions), [runtimeSessions])
  // 本窗口/其它窗口运行中再发、还停在统一调度器 queue.json 里的轮次——从已加载的会话快照读。
  const queuedTurns = useMemo(() => countQueuedTurnsByThread(snapshots), [snapshots])
  /**
   * 本会话的排队条数 = 主进程 native 队列（需求派发 / 并发槽挡住的排队 run）
   *   + 统一调度器里还没派发的排队轮次（输入卡上方那张队列卡的来源）。
   * 两类互不重叠：前者已派发成 run 等槽位，后者还没派发。只算前者会「明明排了却看不到图标」。
   */
  const queuedCountOf = (thread: LocalAgentThreadSummary) => {
    const key = agentThreadKey(thread.projectId, thread.id)
    const loaded = nativeQueueByProject[thread.projectId]
    const native = loaded ? loaded.filter((item) => item.threadId === thread.id).length : (queuedSessions.get(key) ?? 0)
    return native + (queuedTurns.get(key) ?? 0)
  }
  // 网络分页已把常驻数量限制在已加载页内，这里不再二次截断，否则「加载更多」拉到的会话会被 40 条上限吃掉。
  const recentThreads = useMemo(() => [...threads].sort((a, b) => b.updatedAt - a.updatedAt), [threads])
  // 「最近对话」区块高度可拖、可持久化；展开态与折叠轨浮层卡片共用同一条偏好记录，
  // 只是没拖过时两者默认高度不同（卡片更矮，优先把空间让给项目列表）。
  const recentResize = useAgentsSidebarRecentHeight({
    defaultHeight: compactRecent ? AGENTS_SIDEBAR_RECENT_HEIGHT_COMPACT_DEFAULT : AGENTS_SIDEBAR_RECENT_HEIGHT_DEFAULT,
  })
  const recentList = <AgentHistoryList threads={recentThreads} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} projectNameOf={projectNameOf} queuedCountOf={queuedCountOf} emptyText={t('localAgent.noChats')} onThreadContextMenu={onThreadContextMenu} sourceOf={sourceOf} />

  return (
    <aside className="flex h-full w-full min-w-0 flex-col bg-[color:var(--color-card)]/30 transition-colors hover:bg-[color:var(--color-card)]/60">
      <div className="flex items-center gap-1 px-2 pb-2 pt-3">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-xs font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60" onClick={onNewChat}>
          <SquarePen className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
          <span className="min-w-0 truncate">{t('localAgent.newChat')}</span>
          {newChatTargetName ? <span className="ml-auto max-w-[45%] truncate text-[10px] font-normal text-[color:var(--color-muted-foreground)]">{newChatTargetName}</span> : null}
        </button>
        {isGlobal && onSearch ? (
          <button
            type="button"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={onSearch}
            title={t('localAgent.search')}
            aria-label={t('localAgent.search')}
          >
            <Search className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        ) : null}
      </div>

      {isGlobal ? (
        <div ref={recentResize.bodyRef} className="flex min-h-0 flex-1 flex-col px-2 pb-2">
          {/* 高度由用户拖拽决定（默认：折叠卡 132 / 展开 272），超出容器时由 hook 按容器高度钳制。 */}
          <div className="flex min-h-0 shrink-0 flex-col" style={{ height: recentResize.height }}>
            <div className="shrink-0 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.recent')}</div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {recentList}
              {onLoadMoreSessions ? (
                <button type="button" className="mt-0.5 flex w-full items-center rounded-[10px] px-2 py-1 text-left text-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]" onClick={() => onLoadMoreSessions('global')}>
                  {t('localAgent.loadMore')}
                </button>
              ) : null}
            </div>
          </div>

          <div className="mt-1.5 shrink-0">
            <AgentsSidebarSectionResizer isResizing={recentResize.isResizing} label={t('localAgent.resizeRecentHint')} onStartResize={recentResize.startResize} onReset={recentResize.reset} />
          </div>

          <div className="mt-1 flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.projects')}</div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="flex flex-col gap-0.5">
                {sortedProjects.map((project) => {
                  const selected = project.id === currentProjectId
                  const expanded = expandedProjects.has(project.id)
                  const pinned = project.pinned === true
                  const projectThreads = threadsByProject.get(project.id) ?? []
                  const showAllThreads = fullThreadProjects.has(project.id)
                  // 「在跑」交给卡片闪光表达，不再额外点一个蓝点；只有等确认时才多一枚提醒环。
                  const live = projectThreads.some((thread) => thread.status === 'running' || thread.status === 'retrying')
                  const awaitingApproval = projectThreads.some((thread) => thread.status === 'waiting-approval')
                  return (
                    <div key={project.id}>
                      <div
                        className={`group/project relative flex items-center rounded-[10px] transition-colors ${live ? 'agent-project-live-card' : ''} ${selected ? 'bg-[color:var(--color-accent)]/70' : 'hover:bg-[color:var(--color-accent)]/50'}`}
                        onContextMenu={(event) => {
                          if (!onProjectContextMenu) return
                          event.preventDefault()
                          event.stopPropagation()
                          onProjectContextMenu(project, { x: event.clientX, y: event.clientY })
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            // 展开项目即把「当前项目」切过去：顶部「新对话」跟着落在正在看的项目下。收起不改，避免整理列表时误换目标。
                            if (!expanded) onSelectProject?.(project.id)
                            toggleProject(project.id)
                          }}
                          aria-expanded={expanded}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] py-1.5 pl-2 pr-14 text-left"
                        >
                          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
                          <span className="min-w-0 flex-1 truncate text-xs text-[color:var(--color-foreground)]">{projectDisplayName(project)}</span>
                          {awaitingApproval ? (
                            <span className="flex shrink-0 items-center justify-center" title={t(localAgentStatusLabelKey('waiting-approval'))}>
                              <AgentStatusIndicator status="waiting-approval" className="h-4 w-4" />
                            </span>
                          ) : null}
                        </button>
                        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                          {onToggleProjectPin ? (
                            <Tooltip
                              content={pinned ? t('common.unpinProject') : t('common.pinProject')}
                              side="right"
                              delayMs={80}
                              className={`transition-opacity ${pinned ? 'opacity-100' : 'pointer-events-none opacity-0 group-hover/project:pointer-events-auto group-hover/project:opacity-100'} has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100`}
                            >
                              <button
                                type="button"
                                className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] ${pinned ? 'text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                                aria-label={pinned ? t('common.unpinProject') : t('common.pinProject')}
                                aria-pressed={pinned}
                                onClick={() => onToggleProjectPin(project.id)}
                              >
                                <Pin className={`h-3 w-3 ${pinned ? 'fill-current' : ''}`} strokeWidth={1.8} />
                              </button>
                            </Tooltip>
                          ) : null}
                          {onNewChatInProject ? (
                            <Tooltip content={t('localAgent.newChat')} side="right" delayMs={80} className="pointer-events-none opacity-0 transition-opacity group-hover/project:pointer-events-auto group-hover/project:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100">
                              <button
                                type="button"
                                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                                aria-label={t('localAgent.newChat')}
                                onClick={() => onNewChatInProject(project.id)}
                              >
                                <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
                              </button>
                            </Tooltip>
                          ) : null}
                        </div>
                      </div>
                      {expanded ? (
                        <div className="mb-1 pl-5">
                          {projectThreads.length > 0 ? (
                            <>
                              {/* 展开全部时仍然限高，超出在组内滚动，避免一个项目把整栏顶穿。 */}
                              <div className={showAllThreads ? 'max-h-[248px] overflow-y-auto' : undefined}>
                                <AgentHistoryList threads={showAllThreads ? projectThreads : projectThreads.slice(0, PROJECT_THREAD_PREVIEW_LIMIT)} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} compact queuedCountOf={queuedCountOf} onThreadContextMenu={onThreadContextMenu} sourceOf={sourceOf} />
                              </div>
                              {projectThreads.length > PROJECT_THREAD_PREVIEW_LIMIT ? (
                                <button
                                  type="button"
                                  className="mt-0.5 flex w-full items-center rounded-[10px] px-2 py-1 text-left text-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]"
                                  aria-expanded={showAllThreads}
                                  onClick={() => toggleFullThreads(project.id)}
                                >
                                  {showAllThreads ? t('localAgent.hideAllChats') : t('localAgent.showAllChats', { count: projectThreads.length - PROJECT_THREAD_PREVIEW_LIMIT })}
                                </button>
                              ) : null}
                              {onLoadMoreSessions ? (
                                <button
                                  type="button"
                                  className="mt-0.5 flex w-full items-center rounded-[10px] px-2 py-1 text-left text-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]"
                                  onClick={() => onLoadMoreSessions('project', project.id)}
                                >
                                  {t('localAgent.loadMore')}
                                </button>
                              ) : null}
                            </>
                          ) : (
                            <div className="px-2 py-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.noChats')}</div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
                {sortedProjects.length === 0 ? <div className="px-2 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.global.noProjects')}</div> : null}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
          <div className="shrink-0 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.recent')}</div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <AgentHistoryList threads={threads} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} queuedCountOf={queuedCountOf} emptyText={t('localAgent.noChats')} onThreadContextMenu={onThreadContextMenu} sourceOf={sourceOf} />
          </div>
        </div>
      )}

      <div className="border-t border-[color:var(--color-border)] p-2">
        {AGENT_DEMO_ENTRY_VISIBLE && isGlobal && onOpenDemo ? (
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-xs font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-50"
            onClick={onOpenDemo}
            disabled={demoRunning}
          >
            <Sparkles className="h-4 w-4 shrink-0" strokeWidth={1.8} />
            {demoActive ? t('localAgent.demo.append') : t('localAgent.demo.entry')}
          </button>
        ) : null}
        <button type="button" className="flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-xs font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]" onClick={onOpenSettings}>
          <Settings className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          {t('localAgent.settingsLabel')}
        </button>
      </div>
    </aside>
  )
}
