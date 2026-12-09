import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ComposeSheet } from '../components/ComposeSheet'
import { ConnPill } from '../components/ConnPill'
import { MonitorIcon, PlusIcon, StopIcon } from '../components/icons'
import { ProjectSections } from '../components/ThreadList'
import { StopRunSheet } from '../components/StopRunSheet'
import { formatElapsed, isActiveStatus } from '../lib/format'
import { useAppStore } from '../state/appStore'

export function SessionsPage() {
  const navigate = useNavigate()
  const threads = useAppStore((state) => state.threads)
  const projects = useAppStore((state) => state.projects)
  const projectsLoaded = useAppStore((state) => state.projectsLoaded)
  const actions = useAppStore((state) => state.actions)
  const status = useAppStore((state) => state.status)
  const [composeOpen, setComposeOpen] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)

  const ready = status.status === 'ready'

  useEffect(() => {
    if (composeOpen && ready && !projectsLoaded) void actions.refreshAll()
  }, [composeOpen, ready, projectsLoaded, actions])

  const runningThread = threads.find((thread) => isActiveStatus(thread.status))
  const runningProject = projects.find((project) => project.id === runningThread?.projectId)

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
                    setConfirmStop(true)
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

      <StopRunSheet
        open={confirmStop}
        hint={runningThread ? `「${runningThread.title || '未命名会话'}」会立即中断，已完成的工具调用会保留。` : undefined}
        onClose={() => setConfirmStop(false)}
        onConfirm={() => {
          if (runningThread?.lastRunId) void actions.cancelRun(runningThread.projectId, runningThread.lastRunId)
        }}
      />

      <ComposeSheet
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onCreated={(projectId, threadId) => {
          setComposeOpen(false)
          navigate(`/chat/${projectId}/${threadId}`)
        }}
      />
    </div>
  )
}
