import { ChevronDown, ChevronUp, FolderOpen, Search, Settings, Sparkles, SquarePen } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import type { ProjectInfo } from '../../../shared/types'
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
  onSelectProject?: (projectId: string) => void
  onNewChat: () => void
  onOpenThread: (thread: LocalAgentThreadSummary) => void
  onOpenDemo?: () => void
  demoActive?: boolean
  demoRunning?: boolean
  onOpenSettings: () => void
  onSearch?: () => void
}

export function AgentsWorkspaceSidebar({ mode = 'global', projects = [], threads, currentProjectId = null, selectedThreadId, onSelectProject, onNewChat, onOpenThread, onOpenDemo, demoActive = false, demoRunning = false, onOpenSettings, onSearch }: AgentsWorkspaceSidebarProps) {
  const { t } = useI18n()
  const [showAllProjects, setShowAllProjects] = useState(false)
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

  const sortedProjects = useMemo(() => [...projects].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.lastOpened ?? 0) - (a.lastOpened ?? 0) || projectDisplayName(a).localeCompare(projectDisplayName(b))), [projects])
  const activeProjects = sortedProjects.filter((project) => Boolean(project.pinned) || project.id === currentProjectId || (threadsByProject.get(project.id)?.length ?? 0) > 0)
  const quietProjects = sortedProjects.filter((project) => !activeProjects.includes(project))
  const visibleProjects = showAllProjects ? sortedProjects : activeProjects
  const selectedProjectThreads = currentProjectId ? (threadsByProject.get(currentProjectId) ?? []) : []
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
              <AgentHistoryList threads={recentThreads} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} projectNameOf={projectNameOf} emptyText={t('localAgent.noChats')} />
            </div>
          </div>

          <div className="mt-2 flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.projects')}</div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="flex flex-col gap-0.5">
                {visibleProjects.map((project) => {
                  const selected = project.id === currentProjectId
                  return (
                    <div key={project.id}>
                      <button type="button" onClick={() => onSelectProject?.(project.id)} className={`flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left transition-colors ${selected ? 'bg-[color:var(--color-accent)]/70' : 'hover:bg-[color:var(--color-accent)]/50'}`}>
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate text-xs text-[color:var(--color-foreground)]">{projectDisplayName(project)}</span>
                        {threads.some((thread) => thread.projectId === project.id && (thread.status === 'running' || thread.status === 'waiting-approval')) ? <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" /> : null}
                      </button>
                      {selected ? (
                        <div className="mb-1 pl-5">
                          {selectedProjectThreads.length > 0 ? <AgentHistoryList threads={selectedProjectThreads.slice(0, 6)} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} compact /> : <div className="px-2 py-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.noChats')}</div>}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
                {visibleProjects.length === 0 ? <div className="px-2 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.global.noProjects')}</div> : null}
                {quietProjects.length > 0 ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]"
                    onClick={() => setShowAllProjects((current) => !current)}
                  >
                    {showAllProjects ? <ChevronUp className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />}
                    {showAllProjects ? t('localAgent.collapseProjects') : t('localAgent.expandProjects', { count: String(quietProjects.length) })}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-2 pb-2">
          <div className="shrink-0 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.recent')}</div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <AgentHistoryList threads={threads} selectedThreadId={selectedThreadId} onSelectThread={onOpenThread} emptyText={t('localAgent.noChats')} />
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
