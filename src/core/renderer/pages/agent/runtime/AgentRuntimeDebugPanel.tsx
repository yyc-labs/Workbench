import { RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { AgentRuntimeDebugQuery, AgentRuntimeDebugSnapshot } from '../../../../shared/agentRuntime/runtimeApi'
import { ModalShell } from '../../../components/ModalShell'
import { formatRuntimeTime } from '../../../lib/formatRuntimeTime'

type Translate = (key: string, params?: Record<string, string | number>) => string

export interface AgentRuntimeDebugPanelProps {
  open: boolean
  onClose: () => void
  debug: AgentRuntimeDebugSnapshot | null
  loading: boolean
  t: Translate
  locale: string
  onQuery: (query: AgentRuntimeDebugQuery) => void
}

export function AgentRuntimeDebugPanel({ open, onClose, debug, loading, t, locale, onQuery }: AgentRuntimeDebugPanelProps) {
  const [connectionId, setConnectionId] = useState('')
  const [direction, setDirection] = useState('')
  const [contains, setContains] = useState('')

  useEffect(() => {
    if (!open) return
    onQuery({})
    // 只在打开时拉一次全量；后续筛选走本地过滤，避免每次键入都打主进程。
  }, [open, onQuery])

  const entries = useMemo(() => {
    const list = debug?.entries ?? []
    return list.filter((entry) => {
      if (connectionId && entry.connectionId !== connectionId) return false
      if (direction && entry.direction !== direction) return false
      if (contains && !entry.payloadText.toLowerCase().includes(contains.toLowerCase())) return false
      return true
    })
  }, [debug, connectionId, direction, contains])

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[980px]" ariaLabel={t('agentRuntime.debug.title')}>
      <div className="flex max-h-[80vh] flex-col gap-3 p-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('agentRuntime.debug.title')}</div>
            <div className="mt-0.5 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('agentRuntime.debug.note')}</div>
          </div>
          <button type="button" className="button-interactive ml-auto inline-flex h-7 items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 text-[11px] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]" onClick={() => onQuery({})}>
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            {t('agentRuntime.refresh')}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className="quiet-control h-8 rounded-lg px-2 text-[11px] text-[color:var(--color-foreground)]" value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
            <option value="">{t('agentRuntime.debug.allConnections')}</option>
            {(debug?.connections ?? []).map((connection) => (
              <option key={connection.connectionId} value={connection.connectionId}>
                {connection.agentId} · {connection.connectionId.slice(-8)} · {connection.status}
              </option>
            ))}
          </select>
          <select className="quiet-control h-8 rounded-lg px-2 text-[11px] text-[color:var(--color-foreground)]" value={direction} onChange={(event) => setDirection(event.target.value)}>
            <option value="">{t('agentRuntime.debug.allDirections')}</option>
            <option value="incoming">incoming</option>
            <option value="outgoing">outgoing</option>
            <option value="stderr">stderr</option>
          </select>
          <label className="quiet-control flex h-8 items-center gap-1.5 rounded-lg px-2">
            <Search className="h-3 w-3 text-[color:var(--color-muted-foreground)]" />
            <input className="w-48 bg-transparent text-[11px] text-[color:var(--color-foreground)] outline-none" placeholder={t('agentRuntime.debug.search')} value={contains} onChange={(event) => setContains(event.target.value)} />
          </label>
          <span className="ml-auto text-[10px] text-[color:var(--color-muted-foreground)]">
            {entries.length} / {debug?.usage.entries ?? 0}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-[color:var(--color-border)]">
          {entries.length === 0 ? (
            <div className="p-6 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('agentRuntime.debug.empty')}</div>
          ) : (
            <table className="w-full border-collapse text-left text-[11px]">
              <thead className="sticky top-0 bg-[color:var(--color-background)] text-[10px] text-[color:var(--color-muted-foreground)]">
                <tr>
                  <th className="px-2 py-1.5 font-medium">time</th>
                  <th className="px-2 py-1.5 font-medium">direction</th>
                  <th className="px-2 py-1.5 font-medium">method</th>
                  <th className="px-2 py-1.5 font-medium">payload</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={`${entry.connectionId}:${entry.seq}`} className="border-t border-[color:var(--color-border)] align-top">
                    <td className="whitespace-nowrap px-2 py-1.5 text-[color:var(--color-muted-foreground)]">{formatRuntimeTime(entry.at, locale)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-[color:var(--color-foreground)]">
                      {entry.direction}/{entry.kind}
                      {entry.redacted ? <span className="ml-1 rounded-full bg-[color:var(--color-accent)] px-1 py-0.5 text-[9px] text-[color:var(--color-muted-foreground)]">{t('agentRuntime.debug.redacted')}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[10px] text-[color:var(--color-foreground)]">
                      {entry.method ?? '-'}
                      {entry.errorCode !== undefined ? <span className="ml-1 text-[color:var(--color-destructive)]">{entry.errorCode}</span> : null}
                    </td>
                    <td className="px-2 py-1.5">
                      <pre className="max-h-24 overflow-auto whitespace-pre-wrap text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{entry.payloadText}</pre>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </ModalShell>
  )
}
