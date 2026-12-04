import { RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { LocalAgentStorageCleanupResult, LocalAgentStorageInfo, LocalAgentStorageRelocationResult } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useI18n } from '../../i18n'

/**
 * 会话数据落点。
 *
 * 会话记录存在用户 home 下，不随应用安装位置/版本迁移；旧 userData 目录保留为搬迁来源。
 * 搬迁是手动动作且只复制不删除；清除旧目录会先备份到 home，备份完整才删除。
 */
export function LocalAgentStorageSettings() {
  const { t } = useI18n()
  const [info, setInfo] = useState<LocalAgentStorageInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [result, setResult] = useState<LocalAgentStorageRelocationResult | null>(null)
  const [cleanup, setCleanup] = useState<LocalAgentStorageCleanupResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setInfo(await window.electronAPI.getLocalAgentStorageInfo())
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
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  const clearLegacy = useCallback(async () => {
    setClearing(true)
    try {
      const next = await window.electronAPI.clearLocalAgentLegacyStorage()
      setCleanup(next)
      setResult(null)
      setInfo(next.info)
      setClearOpen(false)
      setError(next.error ?? null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setClearing(false)
    }
  }, [])

  const relocateDisabled = busy || clearing || !info?.legacyExists
  const clearDisabled = relocateDisabled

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

      {result ? (
        <p className="mt-3 text-[11px] leading-5 text-[color:var(--color-foreground)]">
          {result.failed.length > 0 ? t('localAgent.settings.storageRelocatePartial', { count: String(result.failed.length) }) : result.copied === 0 ? t('localAgent.settings.storageRelocateNoop') : t('localAgent.settings.storageRelocateDone', { copied: String(result.copied), skipped: String(result.skipped) })}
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
