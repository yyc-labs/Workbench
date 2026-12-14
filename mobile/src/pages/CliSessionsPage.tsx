import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { ConnPill } from '../components/ConnPill'
import { ArrowLeftIcon } from '../components/icons'
import { PullToRefresh } from '../components/PullToRefresh'
import { formatRelative } from '../lib/format'
import { useAppStore } from '../state/appStore'

const AGENT_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  codebuddy: 'CodeBuddy',
  codex: 'Codex',
}

export function CliSessionsPage() {
  const navigate = useNavigate()
  const sessions = useAppStore((state) => state.cliSessions)
  const loaded = useAppStore((state) => state.cliLoaded)
  const status = useAppStore((state) => state.status)
  const loadCliSessions = useAppStore((state) => state.actions.loadCliSessions)

  useEffect(() => {
    if (status.status === 'ready') void loadCliSessions()
  }, [status.status, loadCliSessions])

  return (
    <div className="screen">
      <PullToRefresh className="screen-body cli-sessions-body" onRefresh={() => loadCliSessions()}>
        <div className="stack cli-sessions-stack" style={{ paddingTop: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="icon-btn" onClick={() => navigate('/sessions')} aria-label="返回">
              <ArrowLeftIcon />
            </button>
            <h2 className="screen-title">CLI 会话</h2>
          </div>
          <ConnPill />
          <p className="screen-sub">电脑上终端里 Agent 的会话记录，只读查看。</p>

          {loaded && sessions.length === 0 ? (
            <div className="empty-state">
              <p>还没有发现 CLI 会话。</p>
              <p className="muted">在电脑终端里运行 Claude Code / CodeBuddy / Codex 后会出现在这里。</p>
            </div>
          ) : null}

          {sessions.map((session) => (
            <button key={session.sessionId} type="button" className="card run-card" onClick={() => navigate(`/cli/${session.sessionId}`)}>
              <div className="run-head">
                <span className={`dot ${session.isCurrent ? 'dot-run pulse' : 'dot-muted'}`} />
                <span className="run-label">{AGENT_LABELS[session.agentKind] ?? session.agentKind}</span>
                {session.isCurrent ? <span className="chip chip-queue">当前</span> : null}
                <span className="run-time">{session.lastActivityAt ? formatRelative(session.lastActivityAt) : ''}</span>
              </div>
              <div className="run-title">{session.title || '未命名会话'}</div>
              <div className="run-meta">
                {session.projectId ? <span className="chip chip-project">{session.projectId.slice(0, 12)}</span> : null}
                <span className="chip">{session.messageCount} 条消息</span>
              </div>
            </button>
          ))}
        </div>
      </PullToRefresh>
    </div>
  )
}
