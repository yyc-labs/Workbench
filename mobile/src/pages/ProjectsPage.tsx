import { useNavigate } from 'react-router-dom'
import { ConnPill } from '../components/ConnPill'
import { FolderIcon } from '../components/icons'
import { ProjectSections } from '../components/ThreadList'
import { useAppStore } from '../state/appStore'

export function ProjectsPage() {
  const navigate = useNavigate()
  const threads = useAppStore((state) => state.threads)
  const projects = useAppStore((state) => state.projects)

  return (
    <div className="screen">
      <div className="screen-body with-tabs">
        <div className="stack" style={{ paddingTop: 8 }}>
          <ConnPill />
          <div>
            <h2 className="screen-title">项目</h2>
            <p className="screen-sub">与电脑上同一批项目与会话；点进会话即可继续。</p>
          </div>

          <div className="card list">
            {projects.length === 0 ? <div className="empty">电脑上还没有项目。</div> : null}
            {projects.map((project) => {
              const count = threads.filter((thread) => thread.projectId === project.id && !thread.archivedAt).length
              return (
                <div key={project.id} className="thread" style={{ cursor: 'default' }}>
                  <span className="host-avatar" style={{ width: 32, height: 32, borderRadius: 10 }}>
                    <FolderIcon size={16} />
                  </span>
                  <div className="thread-main">
                    <div className="thread-title">{project.name}</div>
                    <div className="thread-sub ellipsis">{project.path}</div>
                  </div>
                  <span className="chip chip-soft">{count} 个会话</span>
                </div>
              )
            })}
          </div>

          <ProjectSections threads={threads} projects={projects} />

          <button type="button" className="btn btn-ghost btn-block" style={{ marginTop: 4 }} onClick={() => navigate('/sessions')}>
            回到会话
          </button>
        </div>
      </div>
    </div>
  )
}
