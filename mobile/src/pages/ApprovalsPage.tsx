import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApprovalCard } from '../components/ApprovalCard'
import { ConnPill } from '../components/ConnPill'
import { CheckIcon, CloseIcon, ShieldIcon } from '../components/icons'
import { formatRelative } from '../lib/format'
import { useAppStore } from '../state/appStore'

export function ApprovalsPage() {
  const navigate = useNavigate()
  const approvals = useAppStore((state) => state.approvals)
  const resolved = useAppStore((state) => state.resolvedApprovals)
  const respondApproval = useAppStore((state) => state.actions.respondApproval)
  const status = useAppStore((state) => state.status)
  const [busyId, setBusyId] = useState('')

  const respond = (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => {
    setBusyId(id)
    void respondApproval(id, approved, remember, answers, supplement).finally(() => setBusyId(''))
  }

  return (
    <div className="screen">
      <div className="screen-body with-tabs">
        <div className="stack" style={{ paddingTop: 8 }}>
          <ConnPill />
          <div>
            <h2 className="screen-title">审批</h2>
            <p className="screen-sub">来自电脑上 Agent 的请求，与桌面端同源。</p>
          </div>

          {status.status !== 'ready' ? (
            <div className="banner warn">
              未连接电脑，审批无法响应。
              <button type="button" className="link" style={{ marginLeft: 'auto' }} onClick={() => navigate('/connect')}>
                重新连接
              </button>
            </div>
          ) : null}

          {approvals.length === 0 ? (
            <div className="card empty">
              <ShieldIcon size={26} style={{ margin: '0 auto 10px', color: 'var(--ink-3)' }} />
              当前没有待处理的审批。
            </div>
          ) : (
            approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} busy={busyId === approval.id} onRespond={respond} />)
          )}

          {resolved.length > 0 ? (
            <>
              <div className="section-label">已完成</div>
              <div className="card list">
                {resolved.map((item) => (
                  <div key={`${item.id}-${item.at}`} className="thread" style={{ cursor: 'default' }}>
                    <span className="check" style={item.approved ? undefined : { background: 'var(--sunken)', color: 'var(--ink-3)' }}>
                      {item.approved ? <CheckIcon size={11} /> : <CloseIcon size={11} />}
                    </span>
                    <div className="thread-main">
                      <div className="thread-title">{item.approved ? '已允许' : '已拒绝'}</div>
                    </div>
                    <span className="thread-sub">{formatRelative(item.at)}</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
