import { useCallback, useEffect, useMemo, useState } from 'react'
import { Database, Download, Eraser, HardDrive, Loader2, RefreshCw, Trash2, Upload } from 'lucide-react'
import type { CodeSnapshotExportResult, CodeSnapshotGcResult, ProjectSnapshotStats } from '../../../shared/codeSnapshot/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { useI18n } from '../../i18n'
import { projectDisplayName } from '../../lib/projectDisplay'

type ProjectOption = { id: string; name: string; customName?: string }

type SettingsCodeSnapshotPanelProps = {
  projects: ProjectOption[]
}

type ProjectMeta = {
  label: string
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function totals(stats: ProjectSnapshotStats[]): ProjectSnapshotStats {
  return stats.reduce<ProjectSnapshotStats>(
    (acc, item) => ({
      projectId: '',
      objectBytes: acc.objectBytes + item.objectBytes,
      objectCount: acc.objectCount + item.objectCount,
      captured: acc.captured + item.captured,
      pending: acc.pending + item.pending,
      failed: acc.failed + item.failed,
      skipped: acc.skipped + item.skipped,
    }),
    { projectId: '', objectBytes: 0, objectCount: 0, captured: 0, pending: 0, failed: 0, skipped: 0 },
  )
}

function SettingsCodeSnapshotPanel({ projects }: SettingsCodeSnapshotPanelProps) {
  const { t } = useI18n()
  const [stats, setStats] = useState<ProjectSnapshotStats[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pendingAction, setPendingAction] = useState<'prune' | 'clear' | 'export' | 'import' | null>(null)
  const [clearTarget, setClearTarget] = useState<ProjectSnapshotStats | null>(null)
  const [transferProjectId, setTransferProjectId] = useState('')
  const [importPath, setImportPath] = useState('')

  const projectLabels = useMemo(() => {
    const map = new Map<string, string>()
    for (const project of projects) {
      map.set(project.id, project.customName?.trim() || projectDisplayName(project))
    }
    return map
  }, [projects])

  const refresh = useCallback(async () => {
    setIsLoading(true)
    setLoadError(null)
    try {
      setStats(await window.electronAPI.getCodeSnapshotStatsAll())
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t('settingsSnapshot.loadFailed'))
    } finally {
      setIsLoading(false)
    }
  }, [t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const summary = useMemo(() => totals(stats), [stats])

  const reportGc = (result: CodeSnapshotGcResult) => {
    setNotice(t('settingsSnapshot.pruneResult', { objects: result.removedObjects, size: formatBytes(result.freedBytes) }))
  }

  const reportTransfer = (result: CodeSnapshotExportResult, kind: 'export' | 'import') => {
    if (!result.ok) {
      setNotice(t(kind === 'export' ? 'settingsSnapshot.exportFailed' : 'settingsSnapshot.importFailed', { value: result.error || 'unknown' }))
      return
    }
    setNotice(t(kind === 'export' ? 'settingsSnapshot.exportDone' : 'settingsSnapshot.importDone', { records: result.recordCount ?? 0, objects: result.objectCount ?? 0 }))
  }

  const runPrune = async () => {
    setPendingAction('prune')
    setNotice(null)
    try {
      reportGc(await window.electronAPI.pruneCodeSnapshots())
      await refresh()
    } catch (error) {
      setNotice(t('settingsSnapshot.actionFailed', { value: error instanceof Error ? error.message : 'unknown' }))
    } finally {
      setPendingAction(null)
    }
  }

  const runClear = async () => {
    if (!clearTarget) return
    setPendingAction('clear')
    setNotice(null)
    try {
      reportGc(await window.electronAPI.clearCodeSnapshots(clearTarget.projectId))
      setClearTarget(null)
      await refresh()
    } catch (error) {
      setNotice(t('settingsSnapshot.actionFailed', { value: error instanceof Error ? error.message : 'unknown' }))
    } finally {
      setPendingAction(null)
    }
  }

  const runExport = async () => {
    if (!transferProjectId) return
    setPendingAction('export')
    setNotice(null)
    try {
      reportTransfer(await window.electronAPI.exportCodeSnapshots(transferProjectId), 'export')
    } catch (error) {
      setNotice(t('settingsSnapshot.actionFailed', { value: error instanceof Error ? error.message : 'unknown' }))
    } finally {
      setPendingAction(null)
    }
  }

  const runImport = async () => {
    if (!transferProjectId || !importPath.trim()) return
    setPendingAction('import')
    setNotice(null)
    try {
      reportTransfer(await window.electronAPI.importCodeSnapshots(transferProjectId, importPath.trim()), 'import')
      if (importPath.trim()) setImportPath('')
      await refresh()
    } catch (error) {
      setNotice(t('settingsSnapshot.actionFailed', { value: error instanceof Error ? error.message : 'unknown' }))
    } finally {
      setPendingAction(null)
    }
  }

  const metaFor = (projectId: string): ProjectMeta => ({ label: projectLabels.get(projectId) || projectId })

  return (
    <section className="surface-card rounded-[24px] border px-5 py-5" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('settingsSnapshot.title')}</p>
          <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settingsSnapshot.description')}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="outline" className="h-9 px-3.5" onClick={() => void refresh()} disabled={isLoading}>
            <RefreshCw className={isLoading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
            {t('settingsSnapshot.refresh')}
          </Button>
          <Button type="button" variant="outline" className="h-9 px-3.5" onClick={() => void runPrune()} disabled={isLoading || pendingAction !== null}>
            {pendingAction === 'prune' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eraser className="h-4 w-4" />}
            {t('settingsSnapshot.prune')}
          </Button>
        </div>
      </div>

      {loadError ? (
        <p className="mt-4 text-sm" style={{ color: 'var(--color-destructive)' }}>
          {loadError}
        </p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[color:var(--color-muted-foreground)]">
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="h-3.5 w-3.5" strokeWidth={1.8} />
            {t('settingsSnapshot.usage', { objects: summary.objectCount, size: formatBytes(summary.objectBytes) })}
          </span>
          <span>{t('settingsSnapshot.counts', { captured: summary.captured, pending: summary.pending, failed: summary.failed, skipped: summary.skipped })}</span>
        </div>
      )}

      {stats.length > 0 ? (
        <div className="mt-4 max-h-64 overflow-y-auto rounded-[18px] border" style={{ borderColor: 'var(--color-border)' }}>
          {stats.map((item) => (
            <div key={item.projectId} className="flex flex-col gap-2 border-b px-4 py-3 last:border-b-0 md:flex-row md:items-center md:justify-between" style={{ borderColor: 'var(--color-border)' }}>
              <div className="min-w-0">
                <p className="truncate text-sm text-[color:var(--color-foreground)]">{metaFor(item.projectId).label}</p>
                <p className="mt-0.5 text-xs text-[color:var(--color-muted-foreground)]">
                  {t('settingsSnapshot.usage', { objects: item.objectCount, size: formatBytes(item.objectBytes) })} · {t('settingsSnapshot.counts', { captured: item.captured, pending: item.pending, failed: item.failed, skipped: item.skipped })}
                </p>
              </div>
              <Button type="button" variant="destructive" className="h-8 shrink-0 px-3 text-xs" onClick={() => setClearTarget(item)} disabled={pendingAction !== null}>
                <Trash2 className="h-3.5 w-3.5" />
                {t('settingsSnapshot.clear')}
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-xs text-[color:var(--color-muted-foreground)]">{t('settingsSnapshot.empty')}</p>
      )}

      {notice ? (
        <p className="mt-3 text-xs text-[color:var(--color-muted-foreground)]" title={notice}>
          {notice}
        </p>
      ) : null}

      <div className="mt-5 rounded-[18px] border px-4 py-4" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
          <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('settingsSnapshot.transferTitle')}</p>
        </div>
        <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settingsSnapshot.transferDescription')}</p>
        <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-center">
          <Select
            value={transferProjectId}
            onChange={setTransferProjectId}
            ariaLabel={t('settingsSnapshot.transferProjectLabel')}
            placeholder={t('settingsSnapshot.transferProjectPlaceholder')}
            triggerClassName="h-10 md:w-[260px]"
            options={stats.map((item) => ({ value: item.projectId, label: metaFor(item.projectId).label }))}
          />
          <Button type="button" variant="outline" className="h-10 px-4" onClick={() => void runExport()} disabled={!transferProjectId || pendingAction !== null}>
            {pendingAction === 'export' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {t('settingsSnapshot.export')}
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Input value={importPath} onChange={(event) => setImportPath(event.target.value)} placeholder={t('settingsSnapshot.importPathPlaceholder')} className="h-10 min-w-0" />
            <Button type="button" variant="outline" className="h-10 shrink-0 px-4" onClick={() => void runImport()} disabled={!transferProjectId || !importPath.trim() || pendingAction !== null}>
              {pendingAction === 'import' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {t('settingsSnapshot.import')}
            </Button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={clearTarget !== null}
        onClose={() => {
          if (pendingAction === 'clear') return
          setClearTarget(null)
        }}
        onConfirm={() => void runClear()}
        busy={pendingAction === 'clear'}
        ariaLabel={t('settingsSnapshot.clearAriaLabel')}
        title={t('settingsSnapshot.clearConfirmTitle')}
        description={clearTarget ? t('settingsSnapshot.clearConfirmDescription', { project: metaFor(clearTarget.projectId).label, objects: clearTarget.objectCount, size: formatBytes(clearTarget.objectBytes) }) : ''}
        confirmLabel={t('settingsSnapshot.clearConfirmOk')}
        confirmVariant="destructive"
      />
    </section>
  )
}

export { SettingsCodeSnapshotPanel }
