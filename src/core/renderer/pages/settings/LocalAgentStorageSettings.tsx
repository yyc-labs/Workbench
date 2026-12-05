import { Archive, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { LocalAgentConfig, LocalAgentStorageCleanupResult, LocalAgentStorageCompactResult, LocalAgentStorageInfo, LocalAgentStorageRelocationResult, LocalAgentStorageUsage, LocalAgentStorageUsageCategoryKey } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Select } from '../../components/ui/select'
import { useI18n } from '../../i18n'

/** 字节展示：一位小数就够，避免设置页出现 1234567.89 MB 这种噪声。 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

const USAGE_CATEGORY_LABEL: Record<LocalAgentStorageUsageCategoryKey, string> = {
  contexts: 'localAgent.settings.storageUsageContexts',
  backups: 'localAgent.settings.storageUsageBackups',
  logs: 'localAgent.settings.storageUsageLogs',
  attachments: 'localAgent.settings.storageUsageAttachments',
  subagents: 'localAgent.settings.storageUsageSubagents',
  threads: 'localAgent.settings.storageUsageOther',
  migrationBackups: 'localAgent.settings.storageUsageMigration',
}

/** 上下文快照保留份数的快捷选项（-1 = 不限）；当前配置不在列表里时也会补进下拉。 */
const CONTEXT_RETENTION_PRESETS = [-1, 6, 12, 30]

export interface LocalAgentStorageSettingsProps {
  config: LocalAgentConfig
  onPersist: (next: LocalAgentConfig) => Promise<void>
}

/**
 * 会话数据落点与占用。
 *
 * 会话记录存在用户 home 下，不随应用安装位置/版本迁移；旧 userData 目录保留为搬迁来源。
 * 搬迁是手动动作且只复制不删除；清除旧目录会先备份到 home，备份完整才删除。
 * 占用明细让用户看到「到底谁在占盘」，并把压实、打开目录、保留份数这类动作交到用户手里。
 */
export function LocalAgentStorageSettings({ config, onPersist }: LocalAgentStorageSettingsProps) {
  const { t } = useI18n()
  // 保留份数下拉：预设 + 当前值（手改过配置时不至于变成非法选项）。
  const retentionOptions = useMemo(() => {
    const values = [...new Set([...CONTEXT_RETENTION_PRESETS, config.maxContextsPerThread])].sort((a, b) => a - b)
    return values.map((value) => ({ value: String(value), label: value < 0 ? t('localAgent.settings.storageContextRetentionUnlimited') : String(value) }))
  }, [config.maxContextsPerThread, t])
  const [info, setInfo] = useState<LocalAgentStorageInfo | null>(null)
  const [usage, setUsage] = useState<LocalAgentStorageUsage | null>(null)
  const [busy, setBusy] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [result, setResult] = useState<LocalAgentStorageRelocationResult | null>(null)
  const [cleanup, setCleanup] = useState<LocalAgentStorageCleanupResult | null>(null)
  const [compacted, setCompacted] = useState<LocalAgentStorageCompactResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [nextInfo, nextUsage] = await Promise.all([window.electronAPI.getLocalAgentStorageInfo(), window.electronAPI.getLocalAgentStorageUsage()])
      setInfo(nextInfo)
      setUsage(nextUsage)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const relocate = useCallback(async () => {
    setBusy(true)
    try {
      const next = await window.electronAPI.relocateLocalAgentStorage()
      setResult(next)
      setCleanup(null)
      setInfo(next.info)
      setCompacted(null)
      setError(null)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [load])

  const clearLegacy = useCallback(async () => {
    setClearing(true)
    try {
      const next = await window.electronAPI.clearLocalAgentLegacyStorage()
      setCleanup(next)
      setResult(null)
      setInfo(next.info)
      setCompacted(null)
      setError(next.error ?? null)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setClearing(false)
    }
  }, [load])

  const compact = useCallback(async () => {
    setCompacting(true)
    try {
      const next = await window.electronAPI.compactLocalAgentStorage()
      setCompacted(next)
      setError(next.error ?? null)
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCompacting(false)
    }
  }, [load])

  const openFolder = useCallback(async (target: string | undefined | null) => {
    if (!target) return
    try {
      await window.electronAPI.openFolder(target)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  const relocateDisabled = busy || clearing || compacting || !info?.legacyExists
  const clearDisabled = relocateDisabled
  const migrationBackupPath = usage?.migrationBackupBytes ? usage.migrationBackupPath : (info?.lastBackupPath ?? null)

  return (
    <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
      <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.storageTitle')}</h3>
      <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageNote')}</p>

      <div className="mt-4 space-y-3">
        <div>
          <span className="block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.storageCurrentLabel')}</span>
          <code className="mt-1 block break-all rounded-xl border px-3 py-2 font-mono text-[11px] text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
            {info?.dataRoot ?? '—'}
          </code>
          {info ? <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageThreadCount', { count: String(info.threadCount) })}</span> : null}
        </div>

        <div>
          <span className="block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.storageLegacyLabel')}</span>
          <code className="mt-1 block break-all rounded-xl border px-3 py-2 font-mono text-[11px] text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
            {info?.legacyRoot ?? '—'}
          </code>
          {info ? <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{info.legacyExists ? t('localAgent.settings.storageLegacyCount', { count: String(info.legacyThreadCount) }) : t('localAgent.settings.storageLegacyMissing')}</span> : null}
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.storageUsageTitle')}</span>
            <span className="text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{usage ? formatBytes(usage.totalBytes) : '—'}</span>
          </div>
          <div className="mt-2 space-y-1">
            {(usage?.categories ?? [])
              .filter((item) => item.bytes > 0)
              .map((item) => (
                <div key={item.key} className="flex items-baseline justify-between gap-3 text-[11px] text-[color:var(--color-muted-foreground)]">
                  <span>{t(USAGE_CATEGORY_LABEL[item.key])}</span>
                  <span className="tabular-nums">
                    {formatBytes(item.bytes)} · {item.fileCount}
                  </span>
                </div>
              ))}
          </div>
          {/* 迁移备份是旧目录清除时留下的一次性副本，代码不再读它：只展示占用，删不删由用户决定。 */}
          {usage && usage.migrationBackupBytes > 0 ? (
            <div className="mt-3 rounded-xl border px-3 py-2" style={{ borderColor: 'var(--color-border)' }}>
              <div className="flex items-baseline justify-between gap-3 text-[11px]">
                <span className="font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.storageUsageMigration')}</span>
                <span className="tabular-nums text-[color:var(--color-muted-foreground)]">
                  {formatBytes(usage.migrationBackupBytes)} · {usage.migrationBackupFiles}
                </span>
              </div>
              <code className="mt-1 block break-all font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{usage.migrationBackupPath}</code>
              <span className="mt-1 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageUsageMigrationHint')}</span>
            </div>
          ) : null}
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.storageContextRetention')}</span>
          <Select ariaLabel={t('localAgent.settings.storageContextRetention')} value={String(config.maxContextsPerThread)} options={retentionOptions} onChange={(value) => void onPersist({ ...config, maxContextsPerThread: Number(value) })} textSize="xs" triggerClassName="h-8 w-32 text-[11px]" />
          <span className="mt-1 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageContextRetentionHint')}</span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className="quiet-control inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium disabled:opacity-50" disabled={relocateDisabled} onClick={() => void relocate()}>
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
          {busy ? t('localAgent.settings.storageRelocating') : t('localAgent.settings.storageRelocate')}
        </button>
        <button type="button" className="quiet-control inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium text-[color:var(--color-destructive)] disabled:opacity-50" disabled={clearDisabled} onClick={() => setClearOpen(true)}>
          <Trash2 className="h-3.5 w-3.5" />
          {clearing ? t('localAgent.settings.storageClearing') : t('localAgent.settings.storageClear')}
        </button>
        {info?.lastRelocatedAt ? <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageLastRelocated', { time: new Date(info.lastRelocatedAt).toLocaleString() })}</span> : null}
      </div>

      <span className="mt-2 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageRelocateHint')}</span>
      <span className="mt-1 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageClearHint')}</span>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className="quiet-control inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium disabled:opacity-50" disabled={compacting || clearing} onClick={() => void compact()}>
          <Archive className={`h-3.5 w-3.5 ${compacting ? 'animate-pulse' : ''}`} />
          {compacting ? t('localAgent.settings.storageCompacting') : t('localAgent.settings.storageCompact')}
        </button>
        <button type="button" className="quiet-control inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium disabled:opacity-50" disabled={!info?.dataRoot} onClick={() => void openFolder(info?.dataRoot)}>
          <FolderOpen className="h-3.5 w-3.5" />
          {t('localAgent.settings.storageOpenDataRoot')}
        </button>
        {migrationBackupPath ? (
          <button type="button" className="quiet-control inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium" onClick={() => void openFolder(migrationBackupPath)}>
            <FolderOpen className="h-3.5 w-3.5" />
            {t('localAgent.settings.storageOpenMigrationBackup')}
          </button>
        ) : null}
      </div>

      <span className="mt-2 block text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageCompactHint')}</span>

      {result ? (
        <p className="mt-3 text-[11px] leading-5 text-[color:var(--color-foreground)]">
          {result.failed.length > 0 ? t('localAgent.settings.storageRelocatePartial', { count: String(result.failed.length) }) : result.copied === 0 ? t('localAgent.settings.storageRelocateNoop') : t('localAgent.settings.storageRelocateDone', { copied: String(result.copied), skipped: String(result.skipped) })}
        </p>
      ) : null}

      {compacted ? (
        <p className="mt-3 text-[11px] leading-5 text-[color:var(--color-foreground)]">
          {compacted.compactedFiles === 0 && compacted.prunedContexts === 0 && compacted.convertedBackups === 0
            ? t('localAgent.settings.storageCompactNoop')
            : t('localAgent.settings.storageCompactDone', {
                files: String(compacted.compactedFiles),
                before: formatBytes(compacted.bytesBefore),
                after: formatBytes(compacted.bytesAfter),
                contexts: String(compacted.prunedContexts),
                backups: String(compacted.convertedBackups),
              })}
        </p>
      ) : null}

      {cleanup?.cleared && cleanup.backupPath ? <p className="mt-3 break-all text-[11px] leading-5 text-[color:var(--color-foreground)]">{t('localAgent.settings.storageClearDone', { path: cleanup.backupPath, count: String(cleanup.backedUpFiles) })}</p> : null}

      {/* 上次清除的备份位置：让用户随时能找回，而不是只在操作成功的那一刻显示。 */}
      {!cleanup && info?.lastBackupPath ? <p className="mt-3 break-all text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.storageLastBackup', { path: info.lastBackupPath })}</p> : null}

      {error ? <p className="mt-2 text-[11px] leading-5 text-[color:var(--color-destructive)]">{error}</p> : null}

      <ConfirmDialog
        open={clearOpen}
        onClose={() => setClearOpen(false)}
        onConfirm={() => {
          void clearLegacy()
        }}
        ariaLabel={t('localAgent.settings.storageClearConfirmTitle')}
        title={t('localAgent.settings.storageClearConfirmTitle')}
        description={t('localAgent.settings.storageClearConfirmDescription', { count: String(info?.legacyThreadCount ?? 0), path: info?.legacyRoot ?? '' })}
        confirmLabel={t('localAgent.settings.storageClearConfirm')}
        confirmVariant="destructive"
        busy={clearing}
      />
    </section>
  )
}
