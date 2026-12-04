import type { LocalAgentRunStatus } from '../../../shared/localAgent/types'

const S = {
  primary: 'var(--color-primary)',
  warning: 'var(--color-warning)',
  success: 'var(--color-success)',
  destructive: 'var(--color-destructive)',
  muted: 'var(--color-muted-foreground)',
}

/** 方案 C 描边圆环：细圆环包符号；运行中为旋转环 + 呼吸中心点；撤销/取消为裸符号。 */
function statusGlyph(status: LocalAgentRunStatus) {
  switch (status) {
    case 'running':
      return (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.primary} strokeWidth="1.6" strokeLinecap="round" strokeDasharray="30 9" className="agent-status-spin" />
          <circle cx="8" cy="8" r="2" fill={S.primary} className="agent-status-breathe" />
        </>
      )
    case 'queued':
      return (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.muted} strokeWidth="1.4" strokeDasharray="2 2.4" opacity="0.7" />
          <circle cx="8" cy="8" r="1.6" fill={S.muted} opacity="0.55" />
        </>
      )
    case 'waiting-approval':
      return (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.warning} strokeWidth="1.5" />
          <path d="M8 5.2V8l2 1.5" stroke={S.warning} strokeWidth="1.5" fill="none" strokeLinecap="round" />
        </>
      )
    case 'retrying':
      return (
        <g className="agent-status-spin-slow">
          <path d="M13.4 6.6A5.6 5.6 0 1 0 13.8 9.6" fill="none" stroke={S.warning} strokeWidth="1.5" strokeLinecap="round" />
          <path d="M13.9 3.4 13.9 7 10.4 6.1" fill="none" stroke={S.warning} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )
    case 'stalled':
      return (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.warning} strokeWidth="1.5" />
          <path d="M8 4.6v4" stroke={S.warning} strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="8" cy="10.9" r="0.8" fill={S.warning} />
        </>
      )
    case 'success':
      return (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.success} strokeWidth="1.5" />
          <path d="M5.5 8.2 7.2 9.9l3.4-4" stroke={S.success} strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )
    case 'failed':
      return (
        <>
          <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.destructive} strokeWidth="1.5" />
          <path d="M6.2 6.2l3.6 3.6M9.8 6.2l-3.6 3.6" stroke={S.destructive} strokeWidth="1.7" strokeLinecap="round" />
        </>
      )
    case 'cancelled':
      return (
        <>
          <circle cx="8" cy="8" r="6" fill="none" stroke={S.muted} strokeWidth="1.7" strokeLinecap="round" />
          <path d="M4.6 11.4 11.4 4.6" stroke={S.muted} strokeWidth="1.7" strokeLinecap="round" />
        </>
      )
    case 'undone':
      return (
        <>
          <path d="M4.6 5.2h5.2a3.4 3.4 0 0 1 0 6.8H6.6" stroke={S.muted} strokeWidth="1.6" fill="none" strokeLinecap="round" />
          <path d="M6.4 3 4.2 5.2l2.2 2.2" stroke={S.muted} strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )
    default:
      return <circle cx="8" cy="8" r="6.2" fill="none" stroke={S.muted} strokeWidth="1.4" strokeDasharray="2 2.4" opacity="0.7" />
  }
}

export function AgentStatusIndicator({ status, className = '' }: { status: LocalAgentRunStatus; className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className={`shrink-0 ${className}`}>
      {statusGlyph(status)}
    </svg>
  )
}
