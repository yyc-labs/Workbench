import { ShieldAlert } from 'lucide-react'
import { useId, useState } from 'react'
import type { ApprovalRequest } from '../../../shared/approval/types'
import { hasMultipleCommandSegments } from '../../../shared/localAgent/commandRules'
import { useI18n } from '../../i18n'
import { isDemoApproval } from '../../lib/agentDemo'
import { Checkbox } from '../ui/checkbox'

type ApprovalCardProps = {
  request: ApprovalRequest
  onDecision: (approved: boolean, remember?: boolean, answer?: string) => void
}

export function ApprovalCard({ request, onDecision }: ApprovalCardProps) {
  return <CommandCard request={request} onDecision={onDecision} />
}

function CommandCard({ request, onDecision }: ApprovalCardProps) {
  const { t } = useI18n()
  const [remember, setRemember] = useState(false)
  const rememberId = useId()
  const danger = request.danger === true
  const fileWrite = request.kind === 'file-write'
  const browserTab = request.kind === 'browser-tab'
  const browserRisk = request.context?.browserAction?.risk ?? 0
  const fileDelete = fileWrite && request.context?.fileOperation === 'delete'
  const permanent = fileDelete && request.context?.permanent === true
  const dangerLike = danger || permanent || browserRisk >= 3
  // 不可撤销的删除不提供「不再询问」；危险命令改为记到项目规则里（只对本项目生效，critical 永远拦）。
  const projectRememberable = danger && !fileWrite && Boolean(request.context?.projectId) && !isDemoApproval(request)
  // 多段命令（`a; b`、`a && b`）记下来会变成整串放行，所以审批卡上不提供，改为本轮结束后在建议卡里按段记住。
  const splitDangerCommand = projectRememberable && hasMultipleCommandSegments(request.command)
  const canRememberProject = projectRememberable && !splitDangerCommand
  const canRemember = (browserTab || Boolean(request.context?.runId)) && !isDemoApproval(request) && !dangerLike
  const title = browserTab ? t('localAgent.approval.browserTabTitle') : fileWrite ? t(fileDelete ? (permanent ? 'localAgent.approval.fileDeletePermanentTitle' : 'localAgent.approval.fileDeleteTitle') : 'localAgent.approval.fileWriteTitle') : t(danger ? 'localAgent.approval.dangerTitle' : 'localAgent.approval.title')
  const description = browserTab
    ? t('localAgent.approval.browserTabDescription')
    : fileWrite
      ? t(fileDelete ? (permanent ? 'localAgent.approval.fileDeletePermanentDescription' : 'localAgent.approval.fileDeleteDescription') : 'localAgent.approval.fileWriteDescription')
      : t(danger ? 'localAgent.approval.dangerDescription' : 'localAgent.approval.description')
  const acceptLabel = browserTab ? t('localAgent.approval.browserAllow') : fileWrite ? t(fileDelete ? (permanent ? 'localAgent.approval.allowDeletePermanent' : 'localAgent.approval.allowDelete') : 'localAgent.approval.allowWrite') : t('localAgent.approval.run')
  const rememberLabel = browserTab ? t('localAgent.approval.rememberOrigin') : fileWrite ? t('localAgent.approval.rememberPath') : danger ? t('localAgent.approval.rememberProject') : t('localAgent.approval.rememberRun')
  return (
    <div className={`mx-auto w-full max-w-[780px] overflow-hidden rounded-[20px] border bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)] backdrop-blur-[14px] ${dangerLike ? 'border-[color:var(--color-destructive)]/45' : 'border-[color:var(--color-border)]'}`}>
      <div className="flex flex-col gap-2.5 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert className={`h-3.5 w-3.5 shrink-0 ${dangerLike ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-warning)]'}`} strokeWidth={1.8} />
          <span className={`shrink-0 text-xs font-semibold ${dangerLike ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-foreground)]'}`}>{title}</span>
          {request.timeoutSec > 0 ? <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.timeout', { seconds: request.timeoutSec })}</span> : null}
          {request.shell ? <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{request.shell}</span> : null}
          {request.context?.subagent ? (
            <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]" title={request.context.subagent.goal}>
              {t('localAgent.subagent.changeTag')}
            </span>
          ) : null}
          <span className="ml-auto min-w-0 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{request.cwd}</span>
        </div>
        <pre className="max-h-40 overflow-auto rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/35 px-3 py-2 font-mono text-[12px] leading-5 whitespace-pre-wrap break-words text-[color:var(--color-foreground)]">{request.command}</pre>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="min-w-0 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{description}</p>
            {splitDangerCommand ? <p className="min-w-0 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.rememberSplitHint')}</p> : null}
            {canRemember || canRememberProject ? (
              <label htmlFor={rememberId} className="inline-flex items-center gap-1.5 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">
                <Checkbox id={rememberId} className="h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
                {rememberLabel}
              </label>
            ) : null}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button type="button" className="inline-flex h-7 items-center rounded-full border border-[color:var(--color-border)] px-3 text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onDecision(false)}>
              {t('localAgent.approval.reject')}
            </button>
            <button type="button" className="inline-flex h-7 items-center rounded-full bg-primary px-3 text-[11px] font-medium text-white transition-colors hover:bg-primary-hover" onClick={() => onDecision(true, remember)}>
              {acceptLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
