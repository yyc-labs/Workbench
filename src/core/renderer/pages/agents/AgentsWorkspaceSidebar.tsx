import { FolderOpen, Plus, Search, Settings, Sparkles, SquarePen } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { sortProjectsByRecency } from '../../../shared/terminals'
import type { ProjectInfo } from '../../../shared/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { projectDisplayName } from '../../lib/projectDisplay'
import { AgentHistoryList } from '../agent/AgentHistoryList'

type AgentsWorkspaceSidebarProps = {
  /** global = 跨项目工作区；project = 单个项目 Agent 页。两者共用同一套侧栏壳与列表。 */
  mode?: 'global' | 'project'
  projects?: ProjectInfo[]
  threads: LocalAgentThreadSummary[]
  currentProjectId?: string | null
  selectedThreadId: string | null
  /** 项目行右侧的悬浮「新对话」：在该项目下开新会话。 */
  onNewChatInProject?: (projectId: string) => void
  /** 右键项目行：打开该项目在首页项目卡上的右键卡片（独立工作区窗口同样可用）。 */
  onProjectContextMenu?: (project: ProjectInfo, position: { x: number; y: number }) => void
  /** 右键会话行：卡片跟着会话所属项目走。 */
  onThreadContextMenu?: (thread: LocalAgentThreadSummary, position: { x: number; y: number }) => void
  onNewChat: () => void
  onOpenThread: (thread: LocalAgentThreadSummary) => void
  onOpenDemo?: () => void
  demoActive?: boolean
  demoRunning?: boolean
  onOpenSettings: () => void
  onSearch?: () => void
}

export function AgentsWorkspaceSidebar({
  mode = 'global',
  projects = [],
  threads,
  currentProjectId = null,
  selectedThreadId,
  onNewChatInProject,
  onProjectContextMenu,
  onThreadContextMenu,
  onNewChat,
  onOpenThread,
  onOpenDemo,
  demoActive = false,
  demoRunning = false,
  onOpenSettings,
  onSearch,
}: AgentsWorkspaceSidebarProps) {
  const { t } = useI18n()
  const isGlobal = mode === 'global'

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects])
  const projectNameOf = (thread: LocalAgentThreadSummary) => {
    const project = projectById.get(thread.projectId)
    return project ? projectDisplayName(project) : null
  }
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
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set())
  const toggleProject = (projectId: string) => {
    setExpandedProjects((previous) => {
      const next = new Set(previous)
      if (next.has(projectId)) next.delete(projectId)
      else next.add(projectId)
      return next
    })
  }

  // 与「最近项目」卡片同一口径：按最近打开倒序；默认就平铺全部项目。
  const sortedProjects = useMemo(() => sortProjectsByRecency(projects), [projects])
  const recentThreads = useMemo(() => [...threads].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 40), [threads])

  return (
    <aside className="flex h-full w-full min-w-0 flex-col bg-[color:var(--color-card)]/30 transition-colors hover:bg-[color:var(--color-card)]/60">
      <div className="flex items-center gap-1 px-2 pb-2 pt-3">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-xs font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60" onClick={onNewChat}>
          <SquarePen className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
          {t('localAgent.newChat')}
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
        <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
          <div className="shrink-0">
            <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.recent')}</div>
            <div className="max-h-[248px] overflow-y-auto">
              <AgentHistoryList threads={recentThreads} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} projectNameOf={projectNameOf} emptyText={t('localAgent.noChats')} onThreadContextMenu={onThreadContextMenu} />
            </div>
          </div>

          <div className="mt-2 flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.projects')}</div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="flex flex-col gap-0.5">
                {sortedProjects.map((project) => {
                  const selected = project.id === currentProjectId
                  const expanded = expandedProjects.has(project.id)
                  const projectThreads = threadsByProject.get(project.id) ?? []
                  const busy = threads.some((thread) => thread.projectId === project.id && (thread.status === 'running' || thread.status === 'waiting-approval'))
                  return (
                    <div key={project.id}>
                      <div
                        className={`group/project relative flex items-center rounded-[10px] transition-colors ${selected ? 'bg-[color:var(--color-accent)]/70' : 'hover:bg-[color:var(--color-accent)]/50'}`}
                        onContextMenu={(event) => {
                          if (!onProjectContextMenu) return
                          event.preventDefault()
                          event.stopPropagation()
                          onProjectContextMenu(project, { x: event.clientX, y: event.clientY })
                        }}
                      >
                        <button type="button" onClick={() => toggleProject(project.id)} aria-expanded={expanded} className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] py-1.5 pl-2 pr-8 text-left">
                          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
                          <span className="min-w-0 flex-1 truncate text-xs text-[color:var(--color-foreground)]">{projectDisplayName(project)}</span>
                          {busy ? <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" /> : null}
                        </button>
                        {onNewChatInProject ? (
                          <Tooltip
                            content={t('localAgent.newChat')}
                            side="right"
                            delayMs={80}
                            className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover/project:pointer-events-auto group-hover/project:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100"
                          >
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
                      {expanded ? (
                        <div className="mb-1 pl-5">
                          {projectThreads.length > 0 ? (
                            <AgentHistoryList threads={projectThreads.slice(0, 6)} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} compact onThreadContextMenu={onThreadContextMenu} />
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
            <AgentHistoryList threads={threads} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} emptyText={t('localAgent.noChats')} onThreadContextMenu={onThreadContextMenu} />
          </div>
        </div>
      )}

      <div className="border-t border-[color:var(--color-border)] p-2">
        {isGlobal && onOpenDemo ? (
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
