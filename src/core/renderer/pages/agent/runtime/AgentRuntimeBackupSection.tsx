import { useEffect, useState } from 'react'
import type { AgentHostBackupRecord } from '../../../../shared/agentRuntime/runtimeApi'
import type { AgentSessionRef } from '../../../../shared/agentRuntime/types'
import { useI18n } from '../../../i18n'

/**
 * 外部 Agent 工具卡展开区的写入备份入口（G7 / D7）：
 * 只列当前会话产生的 Host 写入备份，避免把别的会话的撤销点混进来。
 */
export function AgentRuntimeBackupSection({ sessionRef }: { sessionRef: AgentSessionRef }) {
  const { t } = useI18n()
  const [records, setRecords] = useState<AgentHostBackupRecord[] | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ id: string; ok: boolean } | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.electronAPI
      .listAgentRuntimeHostBackups({ sessionRef, limit: 20 })
      .then((items) => {
        if (!cancelled) setRecords(items)
      })
      .catch(() => {
        if (!cancelled) setRecords([])
      })
    return () => {
      cancelled = true
    }
  }, [sessionRef.agentId, sessionRef.connectionId, sessionRef.sessionId, sessionRef.projectId])

  if (!records?.length) return null

  const restore = async (id: string) => {
    setBusyId(id)
    setMessage(null)
    try {
      const result = await window.electronAPI.restoreAgentRuntimeHostBackup(id)
      if (!result.ok) throw new Error(result.error ?? 'restore-failed')
      setRecords((current) => current?.filter((item) => item.id !== id) ?? [])
      setMessage({ id, ok: true })
    } catch {
      setMessage({ id, ok: false })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="px-3 py-2">
      <div className="mb-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('agentRuntime.backups.title')}</div>
      <ul className="flex flex-col gap-1">
        {records.map((record) => (
          <li key={record.id} className="flex min-w-0 items-center gap-2 text-[11px] leading-5">
            <span className="min-w-0 flex-1 truncate font-mono text-[color:var(--color-foreground)]" title={record.originalPath}>
              {record.originalPath}
            </span>
            <span className="shrink-0 tabular-nums text-[color:var(--color-muted-foreground)]">{t('agentRuntime.backups.sizeKb', { count: String(Math.max(1, Math.round(record.size / 1024))) })}</span>
            <button type="button" disabled={busyId === record.id} className="quiet-control shrink-0 rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-50" onClick={() => void restore(record.id)}>
              {busyId === record.id ? t('agentRuntime.backups.restoring') : t('agentRuntime.backups.restore')}
            </button>
            {message?.id === record.id ? <span className={`shrink-0 text-[10px] ${message.ok ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-destructive)]'}`}>{message.ok ? t('agentRuntime.backups.restored') : t('agentRuntime.backups.restoreFailed')}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
