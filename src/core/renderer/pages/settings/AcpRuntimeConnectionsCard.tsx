import { AlertTriangle, Loader2, Power, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AgentRuntimeConnectionInfo } from '../../../shared/agentRuntime/runtimeApi'
import { ModalShell } from '../../components/ModalShell'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { formatRuntimeTime } from '../../lib/formatRuntimeTime'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'

const CONNECTION_STATUS_KEY: Record<AgentRuntimeConnectionInfo['status'], string> = {
  starting: 'settings.agents.acp.statusStarting',
  authenticating: 'settings.agents.acp.statusAuthenticating',
  ready: 'settings.agents.acp.statusReady',
  disconnected: 'settings.agents.acp.statusDisconnected',
  failed: 'settings.agents.acp.statusFailed',
}

function connectionStatusTone(status: AgentRuntimeConnectionInfo['status']): string {
  if (status === 'ready') return 'text-[color:var(--color-success)]'
  if (status === 'failed') return 'text-[color:var(--color-destructive)]'
  return 'text-[color:var(--color-warning)]'
}

/** 本地 Agent 设置里的 ACP 常驻进程管理：列出运行中的连接，可手动停掉没用的。 */
export function AcpRuntimeConnectionsCard() {
  const { t, locale } = useI18n()
  const projects = useAppStore((s) => s.projects)
  const connections = useAppStore((s) => s.agentRuntimeConnections)
  const loading = useAppStore((s) => s.agentRuntimeConnectionsLoading)
  const loadConnections = useAppStore((s) => s.loadAgentRuntimeConnections)
  const stopConnection = useAppStore((s) => s.stopAgentRuntimeConnection)
  const [stopTarget, setStopTarget] = useState<AgentRuntimeConnectionInfo | null>(null)
  const [stoppingId, setStoppingId] = useState<string | null>(null)

  useEffect(() => {
    void loadConnections()
  }, [loadConnections])

  const projectLabel = (value: string | null) => {
    if (!value) return t('settings.agents.acp.unknownProject')
    const project = projects.find((item) => item.id === value)
    return project ? projectDisplayName(project) : value
  }

  const stopNow = async (connection: AgentRuntimeConnectionInfo) => {
    setStoppingId(connection.connectionId)
    setStopTarget(null)
    try {
      const stopped = await stopConnection(connection.connectionId)
      if (stopped) toast.success(t('settings.agents.acp.stopped'))
      else toast.error(t('settings.agents.acp.stopMissing'))
      await loadConnections()
    } finally {
      setStoppingId(null)
    }
  }

  // 只在有运行中会话时才确认：空闲连接直接停，和自动回收没有区别。
  const requestStop = (connection: AgentRuntimeConnectionInfo) => {
    if (connection.runningSessions > 0) {
      setStopTarget(connection)
      return
    }
    void stopNow(connection)
  }

  return (
    <section className="surface-card rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('settings.agents.acp.connections')}</h3>
          <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.connectionsHint')}</p>
          <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.oneSessionPerAgent')}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.connectionsCount', { value: connections.length })}</span>
          <button type="button" className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[color:var(--color-foreground)] disabled:opacity-50" onClick={() => void loadConnections()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('settings.agents.acp.refresh')}
          </button>
        </div>
      </div>

      {connections.length === 0 ? (
        <p className="mt-3 rounded-[16px] border border-dashed px-4 py-6 text-center text-xs text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
          {loading ? t('settings.agents.acp.connectionsLoading') : t('settings.agents.acp.connectionsEmpty')}
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          {connections.map((connection) => (
            <div key={connection.connectionId} className="flex flex-wrap items-center gap-3 rounded-[18px] border bg-[color:var(--color-card)]/50 px-4 py-3" style={{ borderColor: 'var(--color-border)' }}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium text-[color:var(--color-foreground)]">{connection.agentLabel}</span>
                  <span className={`text-[10px] font-medium ${connectionStatusTone(connection.status)}`}>{t(CONNECTION_STATUS_KEY[connection.status])}</span>
                  <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{projectLabel(connection.projectId)}</span>
                  {connection.runningSessions > 0 ? <span className="rounded-full bg-[color:var(--color-warning)]/12 px-1.5 py-0.5 text-[10px] font-medium text-[color:var(--color-warning)]">{t('settings.agents.acp.runningSessions', { value: connection.runningSessions })}</span> : null}
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-[color:var(--color-muted-foreground)]">{connection.cwd}</div>
                <div className="mt-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">
                  {t('settings.agents.acp.sessions', { value: connection.sessions })} · {t('settings.agents.acp.lastUsed')} {formatRuntimeTime(connection.lastUsedAt, locale)}
                </div>
              </div>
              <button type="button" className="quiet-control inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)] disabled:opacity-50" onClick={() => requestStop(connection)} disabled={stoppingId === connection.connectionId}>
                {stoppingId === connection.connectionId ? <Loader2 className="h-3 w-3 animate-spin" /> : <Power className="h-3 w-3" />}
                {t('settings.agents.acp.stop')}
              </button>
            </div>
          ))}
        </div>
      )}

      <ModalShell open={Boolean(stopTarget)} onClose={() => setStopTarget(null)} widthClassName="max-w-[460px]" ariaLabel={t('settings.agents.acp.stopTitle')}>
        <div className="space-y-5">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--color-warning-background)', color: 'var(--color-warning)' }}>
              <AlertTriangle className="h-5 w-5" strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settings.agents.acp.stopTitle')}</h3>
              <p className="mt-1 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.stopDescription', { agent: stopTarget?.agentLabel ?? '', project: stopTarget ? projectLabel(stopTarget.projectId) : '' })}</p>
              <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.stopKeepHistory')}</p>
              {stopTarget && stopTarget.runningSessions > 0 ? (
                <p className="mt-2 rounded-xl px-3 py-2 text-xs leading-5" style={{ background: 'var(--color-warning-background)', color: 'var(--color-warning)' }}>
                  {t('settings.agents.acp.stopRunningWarning', { value: stopTarget.runningSessions })}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="quiet-control inline-flex h-9 items-center rounded-full px-4 text-sm font-medium" onClick={() => setStopTarget(null)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="inline-flex h-9 items-center rounded-full bg-[color:var(--color-destructive)] px-4 text-sm font-medium text-[color:var(--color-destructive-foreground)] hover:opacity-90 disabled:opacity-50" disabled={!stopTarget} onClick={() => stopTarget && void stopNow(stopTarget)}>
              {t('settings.agents.acp.stopConfirm')}
            </button>
          </div>
        </div>
      </ModalShell>
    </section>
  )
}
