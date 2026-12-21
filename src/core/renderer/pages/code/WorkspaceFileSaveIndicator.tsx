import { LoaderCircle } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { SaveStatus } from './code.types'

type WorkspaceFileSaveIndicatorProps = {
  isDirty: boolean
  saveStatus: SaveStatus
}

/**
 * 面板 header 上的紧凑变更状态指示：未保存圆点 / 保存中旋转图标。
 * 与主编辑区保存按钮共用同一份 dirty/saveStatus 语义，文案走 i18n。
 */
export function WorkspaceFileSaveIndicator({ isDirty, saveStatus }: WorkspaceFileSaveIndicatorProps) {
  const { t } = useI18n()

  if (saveStatus === 'saving') {
    return (
      <span className="inline-flex shrink-0" title={t('common.saving')}>
        <LoaderCircle className="h-3 w-3 animate-spin text-[color:var(--color-warning)]" aria-label={t('common.saving')} />
      </span>
    )
  }
  if (!isDirty) return null
  return <span role="img" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--color-warning)]" aria-label={t('codeWorkspace.unsavedChanges')} title={t('codeWorkspace.unsavedChanges')} />
}
