import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { AgentSessionMeta } from 'workbench-agent-runtime'
import { AgentQueuedIndicator } from 'workbench-agent-ui'
import { ComposeSheet } from '../components/ComposeSheet'
import { ConnPill } from '../components/ConnPill'
import { ChevronRightIcon, ChevronUpIcon, MonitorIcon, PlusIcon } from '../components/icons'
import { PullToRefresh } from '../components/PullToRefresh'
import { formatRelative, formatSpend } from '../lib/format'
import { encodeRuntimeRef, encodeSessionRef, orderRuntimeSessions, runtimeAgentLabel, runtimeBadges, runtimeProtocolLabel, runtimeSessionActionable, runtimeSessionActive, runtimeTurnLabel } from '../lib/runtimeSession'
import { useAppStore } from '../state/appStore'

function sessionRowKey(session: AgentSessionMeta): string {
  return `${session.ref.agentId}-${session.ref.projectId ?? ''}-${session.ref.sessionId}`
}

function RuntimeRow({ session }: { session: AgentSessionMeta }) {
  const navigate = useNavigate()
  const badges = runtimeBadges(session)
  const active = runtimeSessionActive(session)
  const queued = active && session.turn.status === 'queued' ? 1 : 0
  const spend = formatSpend(session.nativeThread?.spend)
  return (
    <button type="button" className="thread" style={session.parent ? { paddingLeft: 22 } : undefined} onClick={() => navigate(`/session/${encodeRuntimeRef(session)}`)}>
      <div className="thread-main">
        <div className="thread-title">
          {session.parent ? '↳ ' : ''}
          {session.title || '未命名会话'}
        </div>
        <div className={`thread-sub${active ? ' ok' : session.turn.status === 'failed' ? ' warn' : ''}`}>
          <span className="chip chip-project">{runtimeAgentLabel(session)}</span>
          <span>{runtimeTurnLabel(session)}</span>
          <span>· {formatRelative(session.updatedAt)}</span>
          {queued > 0 ? (
            <span className="thread-sub-queued">
              <AgentQueuedIndicator count={queued} size={11} />
              <span>排队</span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="thread-end">
        {spend ? <span className="chip chip-spend">{spend}</span> : null}
        {badges.slice(0, 2).map((badge) => (
          <span key={badge.kind} className={`chip${badge.kind === 'waiting-approval' || badge.kind === 'failed' ? ' chip-warn' : badge.kind === 'running' || badge.kind === 'queued' ? ' chip-queue' : ' chip-soft'}`}>
            {badge.label}
          </span>
        ))}
      </div>
    </button>
  )
}

/** 项目分组：配对前的旧会话折进「更早的会话」，与旧版会话页保持同一套折叠规则。 */
function ProjectSection({ projectName, sessions, cutoff }: { projectName: string; sessions: AgentSessionMeta[]; cutoff: number }) {
  const [olderOpen, setOlderOpen] = useState(false)
  const recent = cutoff > 0 ? sessions.filter((session) => session.updatedAt >= cutoff) : sessions
  const older = cutoff > 0 ? sessions.filter((session) => session.updatedAt < cutoff) : []
  return (
    <div className="stack stack-tight">
      <div className="section-label" style={{ marginTop: 6 }}>
        <span className="sec-dot" />
        {projectName}
      </div>
      <div className="card list">
        {recent.map((session) => (
          <RuntimeRow key={sessionRowKey(session)} session={session} />
        ))}
        {older.length > 0 ? (
          <button type="button" className="thread thread-older" onClick={() => setOlderOpen((open) => !open)}>
            <div className="thread-main">
              <div className="thread-title">更早的会话</div>
              <div className="thread-sub">{older.length} 个</div>
            </div>
            <div className="thread-end">{olderOpen ? <ChevronUpIcon size={15} /> : <ChevronRightIcon size={15} />}</div>
          </button>
        ) : null}
        {olderOpen ? older.map((session) => <RuntimeRow key={sessionRowKey(session)} session={session} />) : null}
      </div>
    </div>
  )
}

export function RuntimeSessionsPage() {
  const navigate = useNavigate()
  const sessions = useAppStore((state) => state.runtimeSessions)
  const loaded = useAppStore((state) => state.runtimeSessionsLoaded)
  const loading = useAppStore((state) => state.runtimeSessionsLoading)
  const cursor = useAppStore((state) => state.runtimeSessionsCursor)
  const includeRemote = useAppStore((state) => state.runtimeIncludeRemote)
  const pairedAt = useAppStore((state) => state.link?.pairedAt ?? 0)
  const projects = useAppStore((state) => state.projects)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)
  const [composeOpen, setComposeOpen] = useState(false)

  const ready = status.status === 'ready'

  useEffect(() => {
    // 进会话页就把所有分页拉完：只取第一页时，超过 50 条的旧会话会一直看不到。
    if (ready) void actions.loadRuntimeSessions({ all: true })
  }, [ready, actions])

  const ordered = useMemo(() => orderRuntimeSessions(sessions.filter((session) => session.state !== 'archived' && runtimeSessionActionable(session))), [sessions])
  const running = useMemo(() => ordered.filter((session) => runtimeSessionActive(session)), [ordered])
  const rest = useMemo(() => ordered.filter((session) => !runtimeSessionActive(session)), [ordered])
  const sections = useMemo(() => {
    const byProject = new Map<string, typeof rest>()
    for (const session of rest) {
      const key = session.ref.projectId ?? ''
      const list = byProject.get(key) ?? []
      list.push(session)
      byProject.set(key, list)
    }
    return [...byProject.entries()]
  }, [rest])

  return (
    <div className="screen">
      <PullToRefresh className="screen-body with-tabs" onRefresh={() => actions.refreshRuntimeSessions()}>
        <div style={{ paddingTop: 8 }} className="stack">
          <div className="row between">
            <ConnPill />
            <button type="button" className="icon-btn" aria-label="切换电脑" onClick={() => navigate('/connect')}>
              <MonitorIcon size={16} />
            </button>
          </div>
          <div className="row between" style={{ marginTop: 4 }}>
            <h2 className="screen-title">会话</h2>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className={`chip ${includeRemote ? 'chip-project' : 'chip-soft'}`} aria-pressed={includeRemote} onClick={() => void actions.loadRuntimeSessions({ includeRemote: !includeRemote, all: true })}>
                远程历史
              </button>
              <button type="button" className="icon-btn icon-btn-soft" aria-label="新建会话" onClick={() => setComposeOpen(true)}>
                <PlusIcon size={17} />
              </button>
            </div>
          </div>
          <p className="screen-sub">本机 Agent 与 ACP Agent 会话在同一处查看；只读来源不进入会话列表。</p>

          {running.length > 0 ? (
            <div className="stack stack-tight">
              <div className="section-label section-label-run" style={{ marginTop: 6 }}>
                <span className="dot dot-run" />
                正在运行 · {running.length} 个
              </div>
              {running.map((session) => {
                const spend = formatSpend(session.nativeThread?.spend)
                return (
                  <button key={sessionRowKey(session)} type="button" className="card run-card" onClick={() => navigate(`/session/${encodeRuntimeRef(session)}`)}>
                    <div className="run-head">
                      <span className={`dot ${session.turn.status === 'waiting-approval' ? 'dot-warn' : 'dot-run pulse'}`} />
                      <span className={`run-label${session.turn.status === 'waiting-approval' ? ' run-label-warn' : ''}`}>{runtimeTurnLabel(session)}</span>
                      <span className="run-time">{formatRelative(session.updatedAt)}</span>
                    </div>
                    <div className="run-title">{session.title || '未命名会话'}</div>
                    <div className="run-meta">
                      <span className="chip chip-project">{runtimeAgentLabel(session)}</span>
                      {runtimeProtocolLabel(session) ? <span className="chip chip-soft">{runtimeProtocolLabel(session)}</span> : null}
                      {spend ? <span className="chip chip-spend">{spend}</span> : null}
                      <span className="chip chip-soft">打开对话 →</span>
                    </div>
                    <div className="progress">
                      <i />
                    </div>
                  </button>
                )
              })}
            </div>
          ) : null}

          {loaded && ordered.length === 0 ? <div className="empty">还没有会话。点右上角「+」新建一个，或先在电脑上开启远程访问。</div> : null}

          {sections.map(([projectId, list]) => (
            <ProjectSection key={projectId || 'unassigned'} projectName={projects.find((project) => project.id === projectId)?.name ?? (projectId ? projectId.slice(0, 8) : '未归属项目')} sessions={list} cutoff={pairedAt} />
          ))}

          {cursor ? (
            <button type="button" className="btn btn-ghost btn-block" disabled={loading} onClick={() => void actions.loadRuntimeSessions({ append: true })}>
              {loading ? '加载中…' : '加载更多会话'}
            </button>
          ) : null}
        </div>
      </PullToRefresh>

      <ComposeSheet
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onCreated={(ref) => {
          setComposeOpen(false)
          void actions.loadRuntimeSessions()
          navigate(`/session/${encodeSessionRef(ref)}`)
        }}
      />
    </div>
  )
}
