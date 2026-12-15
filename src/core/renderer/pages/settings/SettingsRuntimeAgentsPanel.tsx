import { Loader2, RefreshCw, ScrollText } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_ACP_SESSION_CONCURRENCY, MAX_ACP_SESSION_CONCURRENCY, MIN_ACP_SESSION_CONCURRENCY } from '../../../shared/agentRuntime/types'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'
import { AgentRuntimeDebugPanel } from '../agent/runtime/AgentRuntimeDebugPanel'
import { SettingsAcpCustomAgents } from './SettingsAcpCustomAgents'

const AUTH_PROJECT_STORAGE_KEY = 'app:agents-current-project-id'

function readStoredProjectId(): string | null {
  try {
    const value = window.localStorage.getItem(AUTH_PROJECT_STORAGE_KEY)
    return value && value.trim() ? value : null
  } catch {
    return null
  }
}

/**
 * 设置 → Agent 里的 ACP 登录管理：登录按项目生效（Agent 进程用项目路径启动），
 * 对话页只在输入框里选择 Agent，不再承担登录入口。
 */
export function SettingsRuntimeAgentsPanel() {
  const { t, locale } = useI18n()
  const agents = useAppStore((s) => s.agentRuntimeAgents)
  const agentsLoading = useAppStore((s) => s.agentRuntimeAgentsLoading)
  const loadAgents = useAppStore((s) => s.loadAgentRuntimeAgents)
  const authenticate = useAppStore((s) => s.authenticateAgentRuntime)
  const projects = useAppStore((s) => s.projects)
  const runtimeSessions = useAppStore((s) => s.agentRuntimeSessions)
  const debug = useAppStore((s) => s.agentRuntimeDebug)
  const debugLoading = useAppStore((s) => s.agentRuntimeDebugLoading)
  const loadDebug = useAppStore((s) => s.loadAgentRuntimeDebug)
  const [projectId, setProjectId] = useState(() => {
    const stored = readStoredProjectId()
    return stored && projects.some((project) => project.id === stored) ? stored : (projects[0]?.id ?? '')
  })
  const [authingAgent, setAuthingAgent] = useState<string | null>(null)
  const [debugOpen, setDebugOpen] = useState(false)
  const config = useAppStore((s) => s.config)
  const setAcpConcurrency = useAppStore((s) => s.setAgentRuntimeAcpConcurrency)
  const setAcpEnabled = useAppStore((s) => s.setAgentRuntimeAcpEnabled)
  const acpEnabled = config.agentRuntime?.acpEnabled !== false
  const [togglingAcp, setTogglingAcp] = useState(false)
  const concurrency = config.agentRuntime?.acpConcurrency ?? DEFAULT_ACP_SESSION_CONCURRENCY
  const [concurrencyDraft, setConcurrencyDraft] = useState(String(concurrency))

  useEffect(() => {
    setConcurrencyDraft(String(concurrency))
  }, [concurrency])

  /** 并发数只在失焦/回车提交：输入过程中不打断用户，越界值夹回 1–12。 */
  const commitConcurrency = async () => {
    const parsed = Math.trunc(Number(concurrencyDraft))
    const next = Number.isFinite(parsed) ? Math.min(MAX_ACP_SESSION_CONCURRENCY, Math.max(MIN_ACP_SESSION_CONCURRENCY, parsed)) : concurrency
    setConcurrencyDraft(String(next))
    if (next !== concurrency) await setAcpConcurrency(next)
  }

  /** 总开关保存后主动重拉 agent 列表：触发主进程 syncAcpAdapters 释放连接，并刷新灰显态。 */
  const toggleAcp = async (next: boolean) => {
    if (next === acpEnabled || togglingAcp) return
    setTogglingAcp(true)
    try {
      await setAcpEnabled(next)
      await loadAgents(true)
    } finally {
      setTogglingAcp(false)
    }
  }

  useEffect(() => {
    void loadAgents()
  }, [loadAgents])

  useEffect(() => {
    if (projectId && projects.some((project) => project.id === projectId)) return
    const stored = readStoredProjectId()
    setProjectId(stored && projects.some((project) => project.id === stored) ? stored : (projects[0]?.id ?? ''))
  }, [projectId, projects])

  const acpAgents = useMemo(() => agents.filter((agent) => agent.protocol === 'acp'), [agents])
  // 登录状态从该 Agent 的任一会话投影出来（探测结果本身不带 auth 字段）。
  const authStateOf = (agentId: string) => runtimeSessions.find((session) => session.ref.agentId === agentId && session.auth !== 'unknown')?.auth ?? null
  const authLabelKey = (auth: string) => (auth === 'authenticated' ? 'agentRuntime.detail.authAuthenticated' : auth === 'authenticating' ? 'agentRuntime.detail.authAuthenticating' : auth === 'failed' ? 'agentRuntime.detail.authFailed' : 'agentRuntime.detail.authRequired')

  const signIn = async (agentId: string, methodId: string) => {
    if (!projectId) return
    setAuthingAgent(agentId)
    try {
      const result = await authenticate(agentId, projectId, methodId)
      if (result.ok) toast.success(t('settings.agents.acp.signedIn'))
      else toast.error(t('settings.agents.acp.signInFailed'), { description: result.errorCode })
      await loadAgents(true)
    } finally {
      setAuthingAgent(null)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.description')}</p>
      <div className="surface-card rounded-[14px] border px-3 py-3" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('settings.agents.acp.enabledTitle')}</h3>
            <p className="mt-1 text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.enabledNote')}</p>
          </div>
          <div className="quiet-control inline-flex shrink-0 items-center gap-1 rounded-full p-1">
            <button
              type="button"
              disabled={togglingAcp}
              className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium disabled:opacity-50 ${acpEnabled ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
              onClick={() => void toggleAcp(true)}
            >
              {t('settings.agents.acp.enabledOn')}
            </button>
            <button
              type="button"
              disabled={togglingAcp}
              className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium disabled:opacity-50 ${!acpEnabled ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
              onClick={() => void toggleAcp(false)}
            >
              {t('settings.agents.acp.enabledOff')}
            </button>
          </div>
        </div>
        {!acpEnabled ? <p className="mt-2 text-[10px] leading-5 text-[color:var(--color-warning)]">{t('settings.agents.acp.enabledOffHint')}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.project')}</span>
        <Select ariaLabel={t('settings.agents.acp.project')} value={projectId} onChange={setProjectId} textSize="xs" options={projects.map((project) => ({ value: project.id, label: projectDisplayName(project) }))} placeholder={t('settings.agents.acp.noProjects')} />
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void loadAgents(true)
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${agentsLoading ? 'animate-spin' : ''}`} />
          {t('settings.agents.acp.refresh')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setDebugOpen(true)
            void loadDebug()
          }}
        >
          <ScrollText className="h-3.5 w-3.5" />
          {t('settings.agents.acp.traffic')}
        </Button>
      </div>
      <p className="text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.projectHint')}</p>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border px-3 py-2.5" style={{ borderColor: 'var(--color-border)' }}>
        <div className="min-w-0">
          <div className="text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.concurrency')}</div>
          <div className="mt-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.concurrencyHint')}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            type="number"
            min={MIN_ACP_SESSION_CONCURRENCY}
            max={MAX_ACP_SESSION_CONCURRENCY}
            value={concurrencyDraft}
            onChange={(event) => setConcurrencyDraft(event.target.value)}
            onBlur={() => void commitConcurrency()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void commitConcurrency()
            }}
            className="h-8 w-20"
            aria-label={t('settings.agents.acp.concurrency')}
          />
          <span className="text-[10px] text-[color:var(--color-muted-foreground)]">
            {MIN_ACP_SESSION_CONCURRENCY}–{MAX_ACP_SESSION_CONCURRENCY}
          </span>
        </div>
      </div>

      <SettingsAcpCustomAgents />

      {acpAgents.length === 0 ? (
        <p className="rounded-[14px] border border-dashed px-3 py-3 text-center text-xs text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
          {t('settings.agents.acp.empty')}
        </p>
      ) : null}

      {acpAgents.map((agent) => {
        const methods = agent.authMethods ?? []
        const busy = authingAgent === agent.agentId
        return (
          <div key={agent.agentId} className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border px-3 py-2.5" style={{ borderColor: 'var(--color-border)' }}>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[color:var(--color-foreground)]">{agent.label}</span>
                {agent.version ? <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[9px] text-[color:var(--color-muted-foreground)]">{agent.version}</span> : null}
                {(() => {
                  const auth = authStateOf(agent.agentId)
                  if (!auth) return null
                  const tone = auth === 'authenticated' ? 'text-[color:var(--color-success)]' : auth === 'failed' ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-warning)]'
                  return <span className={`text-[9px] font-medium ${tone}`}>{t(authLabelKey(auth))}</span>
                })()}
              </div>
              <div className="mt-0.5 truncate text-[10px] text-[color:var(--color-muted-foreground)]">{agent.available ? agent.protocolVersions.join(' / ') || 'ACP' : (agent.errorCode ?? t('settings.agents.acp.unavailable'))}</div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!agent.available ? (
                <span className="text-[10px] text-[color:var(--color-warning)]">{t('settings.agents.acp.unavailable')}</span>
              ) : methods.length === 0 ? (
                <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.noMethods')}</span>
              ) : methods.length === 1 ? (
                <Button variant="outline" size="sm" loading={busy} disabled={!projectId} onClick={() => void signIn(agent.agentId, methods[0].id)}>
                  {t('settings.agents.acp.signIn')}
                </Button>
              ) : (
                <Select
                  ariaLabel={t('settings.agents.acp.signIn')}
                  value=""
                  placeholder={t('settings.agents.acp.signIn')}
                  disabled={!projectId}
                  textSize="xs"
                  onChange={(methodId) => void signIn(agent.agentId, methodId)}
                  options={methods.map((method) => ({ value: method.id, label: method.name, description: method.description }))}
                />
              )}
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[color:var(--color-muted-foreground)]" /> : null}
            </div>
          </div>
        )
      })}

      {!projectId ? <p className="text-[11px] text-[color:var(--color-warning)]">{t('settings.agents.acp.noProjects')}</p> : null}

      <AgentRuntimeDebugPanel open={debugOpen} onClose={() => setDebugOpen(false)} debug={debug} loading={debugLoading} t={t} locale={locale} onQuery={(query) => void loadDebug(query)} />
    </div>
  )
}
