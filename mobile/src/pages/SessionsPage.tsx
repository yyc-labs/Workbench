import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ConnPill } from '../components/ConnPill'
import { MonitorIcon, PlusIcon, StopIcon } from '../components/icons'
import { Sheet } from '../components/Sheet'
import { ProjectSections } from '../components/ThreadList'
import { formatElapsed, isActiveStatus } from '../lib/format'
import { useAppStore } from '../state/appStore'

export function SessionsPage() {
  const navigate = useNavigate()
  const threads = useAppStore((state) => state.threads)
  const projects = useAppStore((state) => state.projects)
  const actions = useAppStore((state) => state.actions)
  const status = useAppStore((state) => state.status)
  const [composeOpen, setComposeOpen] = useState(false)
  const [composeProject, setComposeProject] = useState('')
  const [composeText, setComposeText] = useState('')
  const [sending, setSending] = useState(false)

  const runningThread = threads.find((thread) => isActiveStatus(thread.status))
  const runningProject = projects.find((project) => project.id === runningThread?.projectId)

  const submit = async () => {
    const projectId = composeProject || projects[0]?.id
    const prompt = composeText.trim()
    if (!projectId || !prompt) return
    setSending(true)
    try {
      const threadId = await actions.sendPrompt(projectId, null, prompt)
      if (threadId) {
        setComposeOpen(false)
        setComposeText('')
        navigate(`/chat/${projectId}/${threadId}`)
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="screen">
      <div className="screen-body with-tabs">
        <div style={{ paddingTop: 8 }} className="stack">
          <div className="row between">
            <ConnPill />
            <button type="button" className="icon-btn" aria-label="切换电脑" onClick={() => navigate('/connect')}>
              <MonitorIcon size={16} />
            </button>
          </div>
          <div className="row between" style={{ marginTop: 4 }}>
            <h2 className="screen-title">会话</h2>
            <button type="button" className="icon-btn icon-btn-soft" aria-label="新建会话" onClick={() => setComposeOpen(true)}>
              <PlusIcon size={17} />
            </button>
          </div>

          {status.status !== 'ready' ? (
            <div className="banner warn" style={{ marginTop: 4 }}>
              {status.status === 'error' ? `连接失败：${status.message ?? ''}` : '未连接电脑，正在显示本地缓存。'}
              <button type="button" className="link" style={{ marginLeft: 'auto' }} onClick={() => navigate('/connect')}>
                重新连接
              </button>
            </div>
          ) : null}

          {runningThread ? (
            <div className="card run-card" onClick={() => navigate(`/chat/${runningThread.projectId}/${runningThread.id}`)}>
              <div className="run-head">
                <span className="dot dot-run pulse" />
                <span className="run-label">正在运行</span>
                <span className="run-time">{formatElapsed(runningThread.createdAt ?? runningThread.updatedAt, null)}</span>
              </div>
              <div className="run-title">{runningThread.title || '未命名会话'}</div>
              <div className="run-meta">
                <span className="chip chip-project">{runningProject?.name ?? runningThread.projectId.slice(0, 6)}</span>
                {runningThread.pendingApprovalCount ? <span className="chip chip-warn">待审批 {runningThread.pendingApprovalCount}</span> : null}
              </div>
              <div className="progress">
                <i />
              </div>
              <div className="run-actions">
                <span className="link">打开对话 →</span>
                <button
                  type="button"
                  className="stop-btn"
                  onClick={(event) => {
                    event.stopPropagation()
                    if (runningThread.lastRunId) void actions.cancelRun(runningThread.projectId, runningThread.lastRunId)
                  }}
                >
                  <StopIcon size={13} />
                  停止
                </button>
              </div>
            </div>
          ) : null}

          <ProjectSections threads={threads} projects={projects} />
        </div>
      </div>

      <Sheet open={composeOpen} title="新建会话" onClose={() => setComposeOpen(false)}>
        <div className="stack">
          <div>
            <div className="card-sub" style={{ marginBottom: 6 }}>
              项目
            </div>
            <div className="row wrap-gap" style={{ flexWrap: 'wrap', gap: 8 }}>
              {projects.map((project) => (
                <button key={project.id} type="button" className={`chip ${composeProject === project.id || (!composeProject && project.id === projects[0]?.id) ? 'chip-project' : 'chip-soft'}`} style={{ height: 30, padding: '0 12px' }} onClick={() => setComposeProject(project.id)}>
                  {project.name}
                </button>
              ))}
            </div>
            {projects.length === 0 ? <div className="empty">电脑上还没有项目。</div> : null}
          </div>
          <textarea className="field-input textarea" placeholder="描述要交给 Agent 的任务…" value={composeText} onChange={(event) => setComposeText(event.target.value)} />
          <button type="button" className="btn btn-primary btn-block" disabled={sending || !composeText.trim() || projects.length === 0} onClick={() => void submit()}>
            {sending ? '正在创建…' : '发送'}
          </button>
        </div>
      </Sheet>
    </div>
  )
}
