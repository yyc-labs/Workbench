import { AlertTriangle, X } from 'lucide-react'
import { ModalShell } from '../../components/ModalShell'
import { Checkbox } from '../../components/ui/checkbox'
import { useI18n } from '../../i18n'
import { getChangeMetaByStatusCode } from './detail.gitOperations'
import type { GitStashFileEntry } from './detail.types'

const MAX_VISIBLE_STASH_FILES = 50

type DetailAiCommitOperationConfirmModalProps = {
  cancelLabel?: string
  confirmAckPassed: boolean
  confirmExactMatch: string
  confirmNeedsAck: boolean
  confirmLabel?: string
  helperText?: string
  onChangeConfirmAck: (passed: boolean) => void
  onClose: () => void
  onConfirm: () => void
  open: boolean
  pendingOperationLabel: string
  pendingOperationMessage: string
  relatedFiles?: GitStashFileEntry[]
  relatedSubject?: string
  riskLevel?: 'normal' | 'high'
  title?: string
}

export function DetailAiCommitOperationConfirmModal({
  cancelLabel,
  confirmAckPassed,
  confirmExactMatch,
  confirmNeedsAck,
  confirmLabel,
  helperText,
  onChangeConfirmAck,
  onClose,
  onConfirm,
  open,
  pendingOperationLabel,
  pendingOperationMessage,
  relatedFiles,
  relatedSubject,
  riskLevel = 'normal',
  title,
}: DetailAiCommitOperationConfirmModalProps) {
  const { t } = useI18n()
  const resolvedTitle = title || `${pendingOperationLabel} ${t('detail.operationConfirmSuffix')}`
  const resolvedCancelLabel = cancelLabel || t('common.cancel')
  const resolvedConfirmLabel = confirmLabel || t('detail.operationConfirmExecute')
  const visibleFiles = relatedFiles?.slice(0, MAX_VISIBLE_STASH_FILES) ?? []
  const hiddenFileCount = (relatedFiles?.length ?? 0) - visibleFiles.length
  const hasRelatedFiles = visibleFiles.length > 0

  const subjectMatch = relatedSubject?.match(/^On (.+?): ([\s\S]+)$/)
  const stashSourceBranch = subjectMatch?.[1]
  const stashNote = subjectMatch?.[2] ?? relatedSubject

  const messageBlock = relatedSubject ? (
    <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
      <p className="text-[11px] font-medium text-[color:var(--color-muted-foreground)]">{t('detail.operationConfirmCurrentAction')}</p>
      <p className="mt-1 text-[12px] text-[color:var(--color-foreground)]">{pendingOperationMessage}</p>
    </div>
  ) : (
    <p className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2 text-[12px] text-[color:var(--color-foreground)]">{pendingOperationMessage}</p>
  )
  const sourceBlock = relatedSubject && (
    <div className="mt-2 rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
      <p className="text-[11px] font-medium text-[color:var(--color-muted-foreground)]">{t('detail.operationConfirmStashSource')}</p>
      <div className="mt-1.5 space-y-1">
        {stashSourceBranch && (
          <div className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.operationConfirmStashSourceBranch')}</span>
            <span className="inline-flex h-5 items-center rounded-full bg-[color:var(--color-accent)] px-2 font-mono text-[10.5px] text-[color:var(--color-foreground)]">{stashSourceBranch}</span>
          </div>
        )}
        <div className="flex items-start gap-2">
          <span className="w-14 shrink-0 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.operationConfirmStashSourceNote')}</span>
          <span className="min-w-0 text-[11.5px] leading-relaxed text-[color:var(--color-foreground)]">{stashNote}</span>
        </div>
      </div>
    </div>
  )
  const riskBlock = riskLevel === 'high' && (
    <div className="mt-2 rounded-[14px] border border-[color:var(--color-destructive)]/28 bg-[color:var(--color-destructive-background)] px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-[color:var(--color-destructive)]">
        <AlertTriangle className="h-3.5 w-3.5" />
        {t('detail.operationConfirmHighRiskSwitch')}
      </p>
      {confirmNeedsAck && (
        <label className="mt-2 flex cursor-pointer items-start gap-2 text-[10.5px] text-[color:var(--color-destructive)]/90">
          <Checkbox className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--color-destructive)]" checked={confirmAckPassed} onChange={(event) => onChangeConfirmAck(event.target.checked)} />
          <span>
            {t('detail.operationConfirmAckLabel')} <span className="font-mono">{confirmExactMatch}</span>
          </span>
        </label>
      )}
    </div>
  )
  const helperBlock = <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{helperText || t('detail.operationConfirmHelper')}</p>

  return (
    <ModalShell open={open} onClose={onClose} widthClassName={hasRelatedFiles ? 'max-w-[760px]' : 'max-w-[420px]'} baseZIndex={1150} ariaLabel={resolvedTitle}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="section-label mb-1">{t('detail.operationConfirmRemoteOperation')}</p>
          <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{resolvedTitle}</p>
        </div>
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onClose} title={t('detail.operationConfirmClose')}>
          <X className="h-4 w-4" />
        </button>
      </div>
      {hasRelatedFiles ? (
        <div className="grid grid-cols-[minmax(0,1fr)_300px] items-start gap-3">
          <div className="min-w-0">
            {messageBlock}
            {sourceBlock}
            {riskBlock}
            {helperBlock}
          </div>
          <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
            <p className="text-[11px] font-medium text-[color:var(--color-muted-foreground)]">{t('detail.operationConfirmStashFilesTitle', { count: relatedFiles?.length ?? 0 })}</p>
            <ul className="mt-1.5 h-[200px] space-y-1 overflow-y-auto pr-1">
              {visibleFiles.map((file) => {
                const meta = getChangeMetaByStatusCode(file.status)
                return (
                  <li key={`${file.status}:${file.path}`} className="flex items-center gap-2">
                    <span className={`inline-flex h-4 shrink-0 items-center rounded-[5px] px-1 text-[9.5px] font-medium ${meta.className}`}>{meta.label}</span>
                    <span className="truncate font-mono text-[11px] text-[color:var(--color-foreground)]" title={file.path}>
                      {file.path}
                    </span>
                  </li>
                )
              })}
            </ul>
            {hiddenFileCount > 0 && <p className="mt-1.5 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.operationConfirmStashFilesMore', { count: hiddenFileCount })}</p>}
          </div>
        </div>
      ) : (
        <>
          {messageBlock}
          {sourceBlock}
          {riskBlock}
          {helperBlock}
        </>
      )}
      <div className="mt-4 flex items-center justify-end gap-2">
        <button type="button" className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onClose}>
          {resolvedCancelLabel}
        </button>
        <button
          type="button"
          className={`inline-flex h-9 items-center justify-center rounded-full px-4 text-xs font-medium text-white transition-colors ${riskLevel === 'high' ? 'bg-[color:var(--color-destructive)] hover:opacity-90' : 'bg-primary hover:bg-primary-hover'} disabled:cursor-not-allowed disabled:opacity-50`}
          disabled={!confirmAckPassed}
          onClick={onConfirm}
        >
          {resolvedConfirmLabel}
        </button>
      </div>
    </ModalShell>
  )
}
