import { useEffect, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import type { LocalAgentCheckpointPreview } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { ModalShell } from '../../components/ModalShell'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Checkbox } from '../../components/ui/checkbox'

type Props = {
  open: boolean
  projectId: string
  runId: string
  onClose: () => void
  onRestored: () => void
}

export function AgentCheckpointRestoreDialog({ open, projectId, runId, onClose, onRestored }: Props) {
  const { t } = useI18n()
  const [preview, setPreview] = useState<LocalAgentCheckpointPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectedUntracked, setSelectedUntracked] = useState<Set<string>>(new Set())
  const [resultNote, setResultNote] = useState<string | null>(null)
  // 二次确认：勾选文件只是选范围，真正落盘前再过一道 ConfirmDialog（勾选 + run ID 前缀）。
  // 恢复会用基线内容覆盖工作区且 App 不保留被覆盖内容，与撤销/删除同一套闸门。
  const [confirmOpen, setConfirmOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setLoading(true)
    setPreview(null)
    setResultNote(null)
    void window.electronAPI.previewAgentRuntimeNativeCheckpoint(projectId, runId).then((value) => {
      setPreview(value)
      // 默认全选可恢复文件；用户手改过的文件默认不选，避免顺手覆盖。
      setSelected(new Set(value.ok ? value.files.filter((file) => !file.userModifiedAfterRun).map((file) => file.path) : []))
      setSelectedUntracked(new Set())
    })
    setLoading(false)
  }, [open, projectId, runId])

  const toggle = (set: Set<string>, path: string, next: boolean) => {
    const copy = new Set(set)
    if (next) copy.add(path)
    else copy.delete(path)
    return copy
  }

  const canRestore = !loading && !busy && preview?.ok === true && (selected.size > 0 || selectedUntracked.size > 0)

  const handleRestore = async () => {
    if (!canRestore) return
    setBusy(true)
    try {
      const result = await window.electronAPI.restoreAgentRuntimeNativeCheckpoint(projectId, runId, [...selected], [...selectedUntracked])
      setResultNote(t(result.ok ? 'localAgent.checkpoint.restoreDone' : 'localAgent.checkpoint.restorePartial', { restored: String(result.restored.length + result.removed.length), skipped: String(result.skipped.length) }))
      if (result.ok) onRestored()
      else void onRestored()
    } finally {
      setConfirmOpen(false)
      setBusy(false)
    }
  }

  return (
    <ModalShell open={open} onClose={busy ? () => undefined : onClose} widthClassName="max-w-[620px]" ariaLabel={t('localAgent.checkpoint.title')}>
      <div className="space-y-4">
        <div>
          <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('localAgent.checkpoint.title')}</h3>
          <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.checkpoint.description')}</p>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-[color:var(--color-muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('localAgent.checkpoint.loading')}
          </div>
        ) : null}
        {preview && !preview.ok ? <p className="rounded-[12px] bg-[color:var(--color-destructive-background)] px-3 py-2 text-xs text-[color:var(--color-destructive)]">{preview.error ?? t('localAgent.checkpoint.unavailable')}</p> : null}

        {preview?.ok ? (
          <div className="max-h-[45vh] space-y-4 overflow-auto pr-1">
            {preview.files.length > 0 ? (
              <section>
                <p className="section-label mb-1.5">{t('localAgent.checkpoint.files')}</p>
                <div className="space-y-1">
                  {preview.files.map((file) => (
                    <label key={file.path} className="flex cursor-pointer items-center gap-2 rounded-[10px] px-2 py-1.5 text-xs hover:bg-[color:var(--color-accent)]/50">
                      <Checkbox className="h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={selected.has(file.path)} onChange={(event) => setSelected(toggle(selected, file.path, event.target.checked))} />
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{file.path}</span>
                      {file.userModifiedAfterRun ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[color:var(--color-warning)]/15 px-1.5 py-0.5 text-[10px] text-[color:var(--color-warning)]">
                          <AlertTriangle className="h-3 w-3" />
                          {t('localAgent.checkpoint.userModified')}
                        </span>
                      ) : null}
                    </label>
                  ))}
                </div>
              </section>
            ) : (
              <p className="text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.checkpoint.noDiff')}</p>
            )}
            {preview.newUntracked.length > 0 ? (
              <section>
                <p className="section-label mb-1.5">{t('localAgent.checkpoint.newFiles')}</p>
                <p className="mb-1.5 text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.checkpoint.newFilesHint')}</p>
                <div className="space-y-1">
                  {preview.newUntracked.map((file) => (
                    <label key={file} className="flex cursor-pointer items-center gap-2 rounded-[10px] px-2 py-1.5 text-xs hover:bg-[color:var(--color-accent)]/50">
                      <Checkbox className="h-3.5 w-3.5 accent-[color:var(--color-destructive)]" checked={selectedUntracked.has(file)} onChange={(event) => setSelectedUntracked(toggle(selectedUntracked, file, event.target.checked))} />
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{file}</span>
                    </label>
                  ))}
                </div>
              </section>
            ) : null}
            {preview.truncated ? <p className="text-[10px] text-[color:var(--color-warning)]">{t('localAgent.checkpoint.truncated')}</p> : null}
          </div>
        ) : null}

        {resultNote ? <p className="rounded-[12px] bg-[color:var(--color-accent)]/60 px-3 py-2 text-xs text-[color:var(--color-foreground)]">{resultNote}</p> : null}

        <div className="flex justify-end gap-2">
          <button type="button" className="inline-flex h-9 items-center rounded-full border border-[color:var(--color-border)] px-4 text-sm text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[color:var(--color-destructive)] px-4 text-sm font-medium text-[color:var(--color-destructive-foreground)] disabled:opacity-50" disabled={!canRestore} onClick={() => setConfirmOpen(true)}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {t('localAgent.checkpoint.restore')}
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => {
          if (!busy) setConfirmOpen(false)
        }}
        onConfirm={handleRestore}
        ariaLabel={t('localAgent.checkpoint.confirmTitle')}
        title={t('localAgent.checkpoint.confirmTitle')}
        description={t('localAgent.checkpoint.confirmDescription', { files: String(selected.size), removed: String(selectedUntracked.size) })}
        confirmLabel={t('localAgent.checkpoint.restore')}
        confirmVariant="destructive"
        riskText={t('localAgent.checkpoint.confirmRisk')}
        ackLabel={t('localAgent.checkpoint.confirmAck')}
        ackToken={runId.slice(0, 8)}
        busy={busy}
      />
    </ModalShell>
  )
}
