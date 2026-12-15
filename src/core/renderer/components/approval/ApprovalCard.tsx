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
  const browserDownload = request.kind === 'browser-download'
  const browserDownloadInfo = request.context?.browserDownload
  const browserAction = request.context?.browserAction
  const browserScript = browserAction?.action === 'evaluate' && Boolean(browserAction.script)
  const browserCss = browserAction?.action === 'inject-css'
  const browserRisk = request.context?.browserAction?.risk ?? 0
  const fileDelete = fileWrite && request.context?.fileOperation === 'delete'
  // G11：链接 / 超大对象无法备份，写入与删除都要提示不可撤销。
  const permanent = fileWrite && request.context?.permanent === true
  const dangerLike = danger || permanent || browserRisk >= 3
  // 不可撤销的删除不提供「不再询问」；危险命令改为记到项目规则里（只对本项目生效，critical 永远拦）。
  const projectRememberable = danger && !fileWrite && Boolean(request.context?.projectId) && !isDemoApproval(request)
  // 多段命令（`a; b`、`a && b`）记下来会变成整串放行，所以审批卡上不提供，改为本轮结束后在建议卡里按段记住。
  const splitDangerCommand = projectRememberable && hasMultipleCommandSegments(request.command)
  const canRememberProject = projectRememberable && !splitDangerCommand
  const canRemember = (browserTab || (Boolean(request.context?.runId) && !browserScript && !browserCss)) && !isDemoApproval(request) && !dangerLike && !browserDownload
  const title = browserDownload
    ? t('localAgent.approval.browserDownloadTitle')
    : browserTab
      ? t('localAgent.approval.browserTabTitle')
      : browserScript
        ? t('localAgent.approval.browserScriptTitle')
        : browserCss
          ? t('localAgent.approval.browserCssTitle')
          : fileWrite
            ? t(fileDelete ? (permanent ? 'localAgent.approval.fileDeletePermanentTitle' : 'localAgent.approval.fileDeleteTitle') : permanent ? 'localAgent.approval.fileWritePermanentTitle' : 'localAgent.approval.fileWriteTitle')
            : t(danger ? 'localAgent.approval.dangerTitle' : 'localAgent.approval.title')
  const description = browserDownload
    ? t('localAgent.approval.browserDownloadDescription')
    : browserTab
      ? t('localAgent.approval.browserTabDescription')
      : browserScript
        ? t('localAgent.approval.browserScriptDescription')
        : browserCss
          ? t('localAgent.approval.browserCssDescription')
          : fileWrite
            ? t(fileDelete ? (permanent ? 'localAgent.approval.fileDeletePermanentDescription' : 'localAgent.approval.fileDeleteDescription') : permanent ? 'localAgent.approval.fileWritePermanentDescription' : 'localAgent.approval.fileWriteDescription')
            : t(danger ? 'localAgent.approval.dangerDescription' : 'localAgent.approval.description')
  const acceptLabel = browserDownload
    ? t('localAgent.approval.browserDownloadAllow')
    : browserTab
      ? t('localAgent.approval.browserAllow')
      : fileWrite
        ? t(fileDelete ? (permanent ? 'localAgent.approval.allowDeletePermanent' : 'localAgent.approval.allowDelete') : permanent ? 'localAgent.approval.allowWritePermanent' : 'localAgent.approval.allowWrite')
        : t('localAgent.approval.run')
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
        {browserDownloadInfo ? (
          <div className="flex flex-col gap-1 rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/25 px-3 py-2 text-[11px] leading-5 text-[color:var(--color-foreground)]">
            <span className="min-w-0 truncate">
              {browserDownloadInfo.owner === 'agent' ? 'Agent tab' : 'User tab'} · {browserDownloadInfo.origin || browserDownloadInfo.url}
            </span>
            <span className="text-[color:var(--color-muted-foreground)]">
              {browserDownloadInfo.bytes ? `${(browserDownloadInfo.bytes / (1024 * 1024)).toFixed(1)} MB` : 'size unknown'} · remaining {(browserDownloadInfo.remainingBytes / (1024 * 1024)).toFixed(1)} MB
            </span>
            <span className="min-w-0 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]" title={browserDownloadInfo.targetPath}>
              {browserDownloadInfo.targetPath}
            </span>
          </div>
        ) : null}
        {browserScript && browserAction?.script ? (
          <details className="rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/25 px-3 py-2">
            <summary className="cursor-pointer text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.browserScriptView')}</summary>
            {browserAction.reasons && browserAction.reasons.length > 0 ? <p className="mt-1 text-[10px] text-[color:var(--color-warning)]">{browserAction.reasons.join(' · ')}</p> : null}
            {browserAction.origin ? <p className="mt-1 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{browserAction.origin}</p> : null}
            <pre className="mt-1 max-h-60 overflow-auto font-mono text-[11px] leading-5 whitespace-pre-wrap break-words text-[color:var(--color-foreground)]">{browserAction.script.slice(0, 20_000)}</pre>
          </details>
        ) : null}
        {browserCss && browserAction?.origin ? <span className="min-w-0 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{browserAction.origin}</span> : null}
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
