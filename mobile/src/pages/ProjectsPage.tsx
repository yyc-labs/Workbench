import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ComposeSheet } from '../components/ComposeSheet'
import { ConnPill } from '../components/ConnPill'
import { ChevronRightIcon, FolderIcon } from '../components/icons'
import { ProjectSheet } from '../components/ProjectSheet'
import { PullToRefresh } from '../components/PullToRefresh'
import { RecentFilesSection } from '../components/RecentFilesSection'
import { formatRelative } from '../lib/format'
import { detectProjectEnvironment, middleTruncatePath, projectTypeLabel, resolveProjectAccentKey } from '../lib/projectDisplay'
import { encodeSessionRef, runtimeSessionActionable } from '../lib/runtimeSession'
import { type RemoteProject, type RemoteProjectTag, useAppStore } from '../state/appStore'

const RECENT_RAIL_LIMIT = 10

type ProjectFilter = { type: 'all' } | { type: 'pinned' } | { type: 'uncategorized' } | { type: 'folder'; folderId: string } | { type: 'tag'; tagId: string }

export function ProjectsPage() {
  const navigate = useNavigate()
  const sessions = useAppStore((state) => state.runtimeSessions)
  const projects = useAppStore((state) => state.projects)
  const projectFolders = useAppStore((state) => state.projectFolders)
  const projectTags = useAppStore((state) => state.projectTags)
  const projectsLoaded = useAppStore((state) => state.projectsLoaded)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)
  const [filter, setFilter] = useState<ProjectFilter>({ type: 'all' })
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [composeProjectId, setComposeProjectId] = useState<string | null>(null)
  const loadingProjects = status.status === 'ready' && !projectsLoaded

  useEffect(() => {
    if (status.status === 'ready' && !projectsLoaded) void actions.refreshAll()
  }, [status.status, projectsLoaded, actions])

  const counts = useMemo(() => {
    const byFolder = new Map<string, number>()
    const byTag = new Map<string, number>()
    for (const project of projects) {
      if (project.folderId) byFolder.set(project.folderId, (byFolder.get(project.folderId) ?? 0) + 1)
      for (const tagId of project.tagIds ?? []) byTag.set(tagId, (byTag.get(tagId) ?? 0) + 1)
    }
    return {
      all: projects.length,
      pinned: projects.filter((project) => project.pinned).length,
      uncategorized: projects.filter((project) => !project.folderId).length,
      byFolder,
      byTag,
    }
  }, [projects])

  const filteredProjects = useMemo(() => {
    switch (filter.type) {
      case 'pinned':
        return projects.filter((project) => project.pinned)
      case 'uncategorized':
        return projects.filter((project) => !project.folderId)
      case 'folder':
        return projects.filter((project) => project.folderId === filter.folderId)
      case 'tag':
        return projects.filter((project) => (project.tagIds ?? []).includes(filter.tagId))
      default:
        return projects
    }
  }, [filter, projects])

  const pinnedProjects = filteredProjects.filter((project) => project.pinned)
  const otherProjects = filteredProjects.filter((project) => !project.pinned)
  const envGroups = useMemo(() => {
    const groups: Array<{ key: 'ubuntu' | 'windows' | 'other'; label: string; projects: RemoteProject[] }> = [
      { key: 'ubuntu', label: 'Ubuntu', projects: [] },
      { key: 'windows', label: 'Windows', projects: [] },
      { key: 'other', label: '其他', projects: [] },
    ]
    for (const project of otherProjects) {
      const env = detectProjectEnvironment(project.path)
      const key = env === 'ubuntu' || env === 'windows' ? env : 'other'
      const group = groups.find((item) => item.key === key)
      group?.projects.push(project)
    }
    return groups.filter((group) => group.projects.length > 0)
  }, [otherProjects])

  const recentProjects = useMemo(
    () =>
      [...projects]
        .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0))
        .filter((project) => project.lastOpened)
        .slice(0, RECENT_RAIL_LIMIT),
    [projects],
  )
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null
  const sessionCount = (projectId: string) => sessions.filter((session) => session.ref.projectId === projectId && session.state !== 'archived' && runtimeSessionActionable(session)).length

  const openProject = (projectId: string) => setActiveProjectId(projectId)

  return (
    <div className="screen">
      <PullToRefresh className="screen-body with-tabs" onRefresh={() => actions.syncNow()}>
        <div className="stack" style={{ paddingTop: 8 }}>
          <ConnPill />
          <div>
            <h2 className="screen-title">项目</h2>
            <p className="screen-sub">与电脑上同一批项目与分类；点进项目查看会话。</p>
          </div>

          {recentProjects.length > 0 ? (
            <div>
              <div className="section-label" style={{ marginBottom: 6 }}>
                <span className="sec-dot" />
                最近项目
              </div>
              <div className="recent-scroll">
                {recentProjects.map((project) => (
                  <button key={project.id} type="button" className="recent-card" onClick={() => openProject(project.id)}>
                    <span className="recent-head">
                      <span className="recent-icon" style={{ color: `var(--project-accent-${resolveProjectAccentKey(project)})` }}>
                        <FolderIcon size={14} />
                      </span>
                      <span className="recent-name">{project.name}</span>
                    </span>
                    <span className="recent-time">{formatRelative(project.lastOpened ?? 0)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* 最近查看：跨项目合并，每条标出所属项目；点一行直接回到那个文件。 */}
          <RecentFilesSection />

          <div className="filter-scroll">
            <FilterChip active={filter.type === 'all'} label="全部" count={counts.all} onClick={() => setFilter({ type: 'all' })} />
            <FilterChip active={filter.type === 'pinned'} label="固定" count={counts.pinned} onClick={() => setFilter({ type: 'pinned' })} />
            <FilterChip active={filter.type === 'uncategorized'} label="未分类" count={counts.uncategorized} onClick={() => setFilter({ type: 'uncategorized' })} />
            {projectFolders.map((folder) => (
              <FilterChip key={folder.id} active={filter.type === 'folder' && filter.folderId === folder.id} label={folder.name} count={counts.byFolder.get(folder.id) ?? 0} dot={folder.color ?? undefined} onClick={() => setFilter({ type: 'folder', folderId: folder.id })} />
            ))}
            {projectTags.map((tag) => (
              <FilterChip key={tag.id} active={filter.type === 'tag' && filter.tagId === tag.id} label={tag.name} count={counts.byTag.get(tag.id) ?? 0} dot={tag.color ?? undefined} onClick={() => setFilter({ type: 'tag', tagId: tag.id })} />
            ))}
          </div>

          {loadingProjects ? (
            <div className="card list">
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="thread skeleton-row" aria-hidden="true">
                  <span className="skeleton-block" style={{ width: 36, height: 36, borderRadius: 11 }} />
                  <div className="thread-main">
                    <span className="skeleton-bar" style={{ width: `${58 - index * 8}%`, height: 12 }} />
                    <span className="skeleton-bar" style={{ width: `${82 - index * 6}%`, height: 9, marginTop: 7 }} />
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {!loadingProjects && projects.length === 0 ? <div className="empty">{status.status === 'ready' ? '电脑上还没有项目。' : '未连接电脑，暂时读不到项目。'}</div> : null}

          {!loadingProjects && projects.length > 0 && filteredProjects.length === 0 ? <div className="empty">这个分类下还没有项目。</div> : null}

          {pinnedProjects.length > 0 ? (
            <ProjectSection title="固定" count={pinnedProjects.length}>
              {pinnedProjects.map((project) => (
                <ProjectRow key={project.id} project={project} tags={projectTags} sessions={sessionCount(project.id)} onOpen={() => openProject(project.id)} />
              ))}
            </ProjectSection>
          ) : null}

          {otherProjects.length > 0 ? (
            envGroups.length > 1 ? (
              envGroups.map((group) => (
                <ProjectSection key={group.key} title={pinnedProjects.length > 0 ? `项目 · ${group.label}` : `项目分组 · ${group.label}`} count={group.projects.length}>
                  {group.projects.map((project) => (
                    <ProjectRow key={project.id} project={project} tags={projectTags} sessions={sessionCount(project.id)} onOpen={() => openProject(project.id)} />
                  ))}
                </ProjectSection>
              ))
            ) : (
              <ProjectSection title={pinnedProjects.length > 0 ? '项目' : '项目分组'} count={otherProjects.length}>
                {otherProjects.map((project) => (
                  <ProjectRow key={project.id} project={project} tags={projectTags} sessions={sessionCount(project.id)} onOpen={() => openProject(project.id)} />
                ))}
              </ProjectSection>
            )
          ) : null}

          <button type="button" className="btn btn-ghost btn-block" style={{ marginTop: 4 }} onClick={() => navigate('/sessions')}>
            回到会话
          </button>
        </div>
      </PullToRefresh>

      <ProjectSheet
        project={activeProject}
        open={Boolean(activeProject)}
        onClose={() => setActiveProjectId(null)}
        onCompose={(projectId) => {
          setActiveProjectId(null)
          setComposeProjectId(projectId)
        }}
      />
      <ComposeSheet
        open={composeProjectId !== null}
        fixedProjectId={composeProjectId}
        onClose={() => setComposeProjectId(null)}
        onCreated={(ref) => {
          setComposeProjectId(null)
          navigate(`/session/${encodeSessionRef(ref)}`)
        }}
      />
    </div>
  )
}

function ProjectSection({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div className="stack stack-tight">
      <div className="section-label" style={{ marginTop: 6 }}>
        <span className="sec-dot" />
        {title}
        <span className="sheet-group-count">{count}</span>
      </div>
      <div className="card list">{children}</div>
    </div>
  )
}

function FilterChip({ label, count, dot, active, onClick }: { label: string; count: number; dot?: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`filter-chip${active ? ' active' : ''}`} onClick={onClick}>
      {dot ? <span className="filter-dot" style={{ background: dot }} /> : null}
      <span className="filter-label">{label}</span>
      <span className="filter-count">{count}</span>
    </button>
  )
}

function ProjectRow({ project, tags, sessions, onOpen }: { project: RemoteProject; tags: RemoteProjectTag[]; sessions: number; onOpen: () => void }) {
  const accent = resolveProjectAccentKey(project)
  const displayTags = (project.tagIds ?? []).map((tagId) => tags.find((tag) => tag.id === tagId)).filter((tag): tag is RemoteProjectTag => Boolean(tag))
  const shownTags = displayTags.slice(0, 3)
  const overflowTags = displayTags.length - shownTags.length
  return (
    <button type="button" className="thread project-row" onClick={onOpen}>
      <span className="project-tile" style={{ color: `var(--project-accent-${accent})`, background: `var(--project-accent-soft-${accent})` }}>
        <FolderIcon size={17} />
      </span>
      <div className="thread-main">
        <div className="project-name-line">
          <span className="thread-title">{project.name}</span>
          {project.pinned ? <span className="pin-dot" title="已固定" /> : null}
        </div>
        {shownTags.length > 0 ? (
          <div className="project-tags">
            {shownTags.map((tag) => (
              <span key={tag.id} className="tag-chip">
                <span className="tag-dot" style={{ background: tag.color ?? 'var(--primary)' }} />
                {tag.name}
              </span>
            ))}
            {overflowTags > 0 ? <span className="tag-chip tag-more">+{overflowTags}</span> : null}
          </div>
        ) : null}
        <div className="project-meta">
          <span className="project-path">{middleTruncatePath(project.path)}</span>
          <span className="meta-sep">/</span>
          <span className="meta-fixed">{projectTypeLabel(project)}</span>
          {project.packageManager ? (
            <>
              <span className="meta-sep">/</span>
              <span className="meta-fixed">{project.packageManager}</span>
            </>
          ) : null}
        </div>
      </div>
      <div className="thread-end">
        {sessions > 0 ? <span className="chip chip-soft">{sessions}</span> : null}
        <ChevronRightIcon size={15} />
      </div>
    </button>
  )
}
