import { X } from 'lucide-react'
import { ModalShell } from '../../components/ModalShell'
import { useI18n } from '../../i18n'

type UnsavedChangesDialogProps = {
  open: boolean
  /** 正文说明：由调用方按场景给出（切换文件 / 重新加载 / 关闭面板）。 */
  description: string
  onConfirm: () => void
  onCancel: () => void
  ariaLabel?: string
  baseZIndex?: number
}

/**
 * 未保存修改确认弹层：主编辑区切换文件/重载与工作区复用面板关闭共用，
 * 保证两处交互与视觉一致。标题、提示、按钮文案统一在这里，场景差异只体现在 description。
 */
export function UnsavedChangesDialog({ open, description, onConfirm, onCancel, ariaLabel, baseZIndex = 1100 }: UnsavedChangesDialogProps) {
  const { t } = useI18n()

  return (
    <ModalShell open={open} onClose={onCancel} widthClassName="max-w-[440px]" baseZIndex={baseZIndex} ariaLabel={ariaLabel ?? t('codeWorkspace.unsavedAria')}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="section-label mb-1">{t('codeWorkspace.unsavedTitle')}</p>
          <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('codeWorkspace.unsavedCurrentFile')}</p>
        </div>
        <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onCancel} title={t('common.close')}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2 text-[12px] text-[color:var(--color-foreground)]">{description}</p>
      <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.unsavedHint')}</p>
      <div className="mt-4 flex items-center justify-end gap-2">
        <button type="button" className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button type="button" className="inline-flex h-9 items-center justify-center rounded-full bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary-hover" onClick={onConfirm}>
          {t('codeWorkspace.discardAndContinue')}
        </button>
      </div>
    </ModalShell>
  )
}
