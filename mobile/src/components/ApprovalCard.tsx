import { formatRelative } from '../lib/format'
import type { ApprovalView } from '../state/appStore'
import { CheckIcon, CloseIcon, FileIcon, ShieldIcon, TerminalIcon } from './icons'

function kindLabel(kind: string): string {
  switch (kind) {
    case 'command':
      return '命令执行'
    case 'question':
      return '提问'
    case 'file-write':
      return '文件写入'
    case 'browser-tab':
      return '浏览器标签'
    case 'browser-download':
      return '浏览器下载'
    default:
      return kind
  }
}

function kindTitle(approval: ApprovalView): string {
  if (approval.kind === 'question') return 'Agent 需要你的决定'
  if (approval.kind === 'file-write') return approval.context?.fileOperation === 'delete' ? '删除文件需要确认' : '写入文件需要确认'
  if (approval.kind === 'browser-tab') return 'Agent 想访问其他标签页'
  if (approval.kind === 'browser-download') return '下载文件需要确认'
  return '命令需要确认'
}

export function isDesktopOnlyApproval(approval: ApprovalView): boolean {
  return approval.danger === true || (approval.kind === 'file-write' && approval.context?.permanent === true)
}

export function ApprovalCard({ approval, onRespond, busy }: { approval: ApprovalView; onRespond: (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => void; busy?: boolean }) {
  const desktopOnly = isDesktopOnlyApproval(approval)
  const danger = approval.danger === true || approval.context?.permanent === true
  return (
    <div className={`card approval${danger ? ' danger-strip' : ''}`}>
      <div className="ap-head">
        <span className={`ap-ic${desktopOnly ? '' : ' warn'}`}>{approval.kind === 'command' ? <TerminalIcon size={15} /> : approval.kind === 'file-write' ? <FileIcon size={15} /> : <ShieldIcon size={15} />}</span>
        <div className="ap-title">
          {kindTitle(approval)}
          <div className="ap-sub">
            {kindLabel(approval.kind)} · {formatRelative(approval.createdAt)}
            {approval.context?.projectId ? ` · ${approval.context.projectId.slice(0, 6)}` : ''}
          </div>
        </div>
        <span className={`chip ${desktopOnly ? 'chip-danger' : 'chip-warn'}`}>{desktopOnly ? '需电脑确认' : '待处理'}</span>
      </div>

      {approval.kind === 'question' && approval.questions?.length ? (
        <div>
          {approval.questions.map((question, questionIndex) => (
            <div key={`${approval.id}-q${questionIndex}`} style={{ marginTop: 9 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{question.question}</div>
              <div className="wrap-gap-sm" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {question.options.map((option) => (
                  <span key={option} className="chip chip-soft" style={{ height: 26, padding: '0 10px' }}>
                    {option}
                  </span>
                ))}
              </div>
            </div>
          ))}
          <div className="ap-context">手机端暂不支持回答开放式提问，请到电脑上处理。</div>
        </div>
      ) : (
        <div className="cmd">{approval.command}</div>
      )}

      {approval.cwd ? <div className="ap-context">工作区 {approval.cwd}</div> : null}

      {desktopOnly ? (
        <div className="banner warn" style={{ marginTop: 9 }}>
          高危操作仅可在电脑上确认，远程端保持挂起。
        </div>
      ) : null}

      <div className="ap-actions">
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy || desktopOnly} onClick={() => onRespond(approval.id, false)}>
          <CloseIcon size={13} />
          拒绝
        </button>
        {approval.kind === 'command' && !approval.danger ? (
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy || desktopOnly} onClick={() => onRespond(approval.id, true, true)}>
            本会话允许
          </button>
        ) : null}
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || desktopOnly} onClick={() => onRespond(approval.id, true)}>
          <CheckIcon size={13} />
          允许一次
        </button>
      </div>
    </div>
  )
}
