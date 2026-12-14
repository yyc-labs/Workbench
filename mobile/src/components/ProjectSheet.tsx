import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatRelative } from '../lib/format'
import { projectTypeLabel } from '../lib/projectDisplay'
import { encodeRuntimeRef, runtimeAgentLabel, runtimeSessionActionable, runtimeSessionActive, runtimeTurnLabel } from '../lib/runtimeSession'
import { type RemoteProject, useAppStore } from '../state/appStore'
import type { AgentSessionMeta } from 'workbench-agent-runtime'
import { ChevronRightIcon, FolderIcon, PlusIcon } from './icons'
import { ProjectInsightSheet } from './ProjectInsightSheet'
import { RecentFilesSection } from './RecentFilesSection'
import { Sheet } from './Sheet'

type ProjectSheetProps = {
  project: RemoteProject | null
  open: boolean
  onClose: () => void
  onCompose: (projectId: string) => void
}

/** 项目弹窗：该项目的可交互会话（本机 / ACP），归档会话可原地恢复。 */
export function ProjectSheet({ project, open, onClose, onCompose }: ProjectSheetProps) {
  const navigate = useNavigate()
  const sessions = useAppStore((state) => state.runtimeSessions)
  const sessionsLoaded = useAppStore((state) => state.runtimeSessionsLoaded)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)
  const [restoringRef, setRestoringRef] = useState('')
  const [insightOpen, setInsightOpen] = useState(false)

  useEffect(() => {
    if (!open || status.status !== 'ready' || sessionsLoaded) return
    void actions.loadRuntimeSessions()
  }, [actions, open, sessionsLoaded, status.status])

  const projectSessions = useMemo(() => (project ? sessions.filter((session) => session.ref.projectId === project.id && runtimeSessionActionable(session)) : []), [project, sessions])
  const activeSessions = projectSessions.filter((session) => session.state !== 'archived')
  const archivedSessions = projectSessions.filter((session) => session.state === 'archived')

  const openSession = (session: AgentSessionMeta) => {
    onClose()
    navigate(`/session/${encodeRuntimeRef(session)}`)
  }

  const restoreSession = async (session: AgentSessionMeta) => {
    setRestoringRef(encodeRuntimeRef(session))
    try {
      await actions.archiveRuntimeSession(session.ref, false)
    } finally {
      setRestoringRef('')
    }
  }

  if (!project) return null
  const empty = activeSessions.length === 0 && archivedSessions.length === 0

  return (
    <Sheet
      open={open}
      title={project.name}
      onClose={onClose}
      header={
        <div className="stack" style={{ marginBottom: 12 }}>
          <div className="project-sheet-sub">
            <span>{project.path}</span> <span className="meta-sep">/</span> {projectTypeLabel(project)}
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={() => onCompose(project.id)}>
            <PlusIcon size={16} />
            新建会话
          </button>
          <button
            type="button"
            className="btn btn-quiet btn-block"
            onClick={() => {
              onClose()
              navigate(`/files/${project.id}`)
            }}
          >
            <FolderIcon size={16} />
            浏览文件
          </button>
          <button type="button" className="btn btn-quiet btn-block" onClick={() => setInsightOpen(true)}>
            项目状态（Git / 运行任务）
          </button>
        </div>
      }
    >
      <div className="stack">
        {/* 项目内最近看过的文件：与项目页共用同一份记录，点一行就回到文件页打开预览。 */}
        <RecentFilesSection projectId={project.id} label="最近查看" limit={5} onBeforeOpen={onClose} />

        {empty ? <div className="empty">这个项目还没有会话，点上方「新建会话」开始。</div> : null}

        {activeSessions.length > 0 ? (
          <Group label="会话" count={activeSessions.length}>
            {activeSessions.map((session) => (
              <SessionLine key={encodeRuntimeRef(session)} session={session} onClick={() => openSession(session)} trailing={<ChevronRightIcon size={15} />} />
            ))}
          </Group>
        ) : null}

        {archivedSessions.length > 0 ? (
          <Group label="已归档" count={archivedSessions.length} hint="恢复后回到会话列表">
            {archivedSessions.map((session) => (
              <SessionLine
                key={encodeRuntimeRef(session)}
                session={session}
                sub={`已归档 · ${formatRelative(session.updatedAt)}`}
                disabled={restoringRef !== ''}
                trailing={
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={restoringRef === encodeRuntimeRef(session)}
                    onClick={(event) => {
                      event.stopPropagation()
                      void restoreSession(session)
                    }}
                  >
                    {restoringRef === encodeRuntimeRef(session) ? '恢复中…' : '恢复'}
                  </button>
                }
              />
            ))}
          </Group>
        ) : null}
      </div>
      <ProjectInsightSheet open={insightOpen} projectId={project.id} onClose={() => setInsightOpen(false)} />
    </Sheet>
  )
}

function Group({ label, count, hint, children }: { label: string; count: number; hint?: string; children: ReactNode }) {
  return (
    <div className="sheet-group">
      <div className="section-label" style={{ marginBottom: 6 }}>
        <span className="sec-dot" />
        {label}
        <span className="sheet-group-count">{count}</span>
        {hint ? <span className="sheet-group-hint">{hint}</span> : null}
      </div>
      <div className="card list">{children}</div>
    </div>
  )
}

function SessionLine({ session, sub, trailing, onClick, disabled = false }: { session: AgentSessionMeta; sub?: string; trailing?: ReactNode; onClick?: () => void; disabled?: boolean }) {
  const active = runtimeSessionActive(session)
  const waiting = session.turn.status === 'waiting-approval'
  const subText = sub ?? `${runtimeAgentLabel(session)} · ${runtimeTurnLabel(session)} · ${formatRelative(session.updatedAt)}`
  const content = (
    <>
      <div className="thread-main">
        <div className="thread-title">
          {session.parent ? '↳ ' : ''}
          {session.title || '未命名会话'}
        </div>
        <div className={`thread-sub${active ? ' ok' : waiting ? ' warn' : ''}`}>{subText}</div>
      </div>
      <div className="thread-end">
        {waiting ? <span className="chip chip-warn">待审批</span> : null}
        {trailing}
      </div>
    </>
  )
  if (!onClick) return <div className="thread thread-static">{content}</div>
  return (
    <button type="button" className="thread" disabled={disabled} onClick={onClick}>
      {content}
    </button>
  )
}
