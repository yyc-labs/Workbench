import { AlertTriangle, Bot, CheckCircle2, ChevronDown, Copy, RefreshCw, Sparkles, Terminal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentCapabilityCliPackageInfo, AgentCapabilityEnvOption, AgentCapabilityMatrixResult, AgentCapabilityScope, AgentCapabilitySkillDocResult, AgentCapabilitySkillState } from '../../../shared/agentCapability/types'
import { Select } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { useI18n, useLocale } from '../../i18n'
import { useAppStore } from '../../stores/appStore'

/** 设置页「Agent 能力」面板（docs/todo/22 §11）：main 走 application 用例，这里只做展示与参数收集。 */

const STATE_ORDER: AgentCapabilitySkillState[] = ['not_installed', 'outdated', 'installed', 'newer', 'modified', 'foreign', 'partial_uninstall', 'orphaned']
const MUTABLE_STATES: AgentCapabilitySkillState[] = ['not_installed', 'outdated', 'installed']

function stateBadgeClass(state: AgentCapabilitySkillState): string {
  if (state === 'installed') return 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]'
  if (state === 'not_installed') return 'bg-[color:var(--color-muted)]/60 text-[color:var(--color-muted-foreground)]'
  if (state === 'outdated') return 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]'
  return 'bg-[color:var(--color-destructive)]/12 text-[color:var(--color-destructive)]'
}

export function SettingsAgentCapabilityPanel() {
  const { t } = useI18n()
  const locale = useLocale()
  const projects = useAppStore((s) => s.projects)
  const [envs, setEnvs] = useState<AgentCapabilityEnvOption[]>([{ id: 'windows', label: 'Windows' }])
  const [envId, setEnvId] = useState('windows')
  const [scope, setScope] = useState<AgentCapabilityScope>('user')
  const [projectPath, setProjectPath] = useState<string>('')
  const [matrix, setMatrix] = useState<AgentCapabilityMatrixResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [matrixError, setMatrixError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [docs, setDocs] = useState<Record<string, AgentCapabilitySkillDocResult | 'loading'>>({})
  const [cliPackage, setCliPackage] = useState<AgentCapabilityCliPackageInfo | null>(null)

  const projectOptions = useMemo(() => projects.map((project) => ({ value: project.path, label: project.customName || project.name || project.path })), [projects])

  const loadMatrix = useCallback(async () => {
    setLoading(true)
    setMatrixError(null)
    setExpandedKey(null)
    try {
      setMatrix(await window.electronAPI.agentCapability.getMatrix({ envId, scope, projectPath: scope === 'project' ? projectPath : undefined }))
    } catch (error) {
      setMatrixError(error instanceof Error ? error.message : String(error))
      setMatrix(null)
    } finally {
      setLoading(false)
    }
  }, [envId, scope, projectPath])

  useEffect(() => {
    void (async () => {
      try {
        const list = await window.electronAPI.agentCapability.listEnvs()
        setEnvs((current) => (list.length > 0 ? list : current))
        setEnvId((current) => (list.some((entry) => entry.id === current) ? current : 'windows'))
      } catch {
        // 环境探测失败不阻塞面板：至少保留 Windows。
      }
    })()
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        setCliPackage(await window.electronAPI.agentCapability.getCliPackage())
      } catch {
        // 安装源探测失败不阻塞面板：npm 命令仍然可复制。
      }
    })()
  }, [])

  useEffect(() => {
    if (scope === 'project' && !projectPath) return
    void loadMatrix()
  }, [loadMatrix, scope, projectPath])

  const toggleSkill = async (agent: string, skillId: string) => {
    const key = `${agent}:${skillId}`
    if (expandedKey === key) {
      setExpandedKey(null)
      return
    }
    setExpandedKey(key)
    if (docs[skillId]) return
    setDocs((current) => ({ ...current, [skillId]: 'loading' }))
    try {
      const result = await window.electronAPI.agentCapability.readSkillDoc({ skillId })
      setDocs((current) => ({ ...current, [skillId]: result }))
    } catch (error) {
      setDocs((current) => ({ ...current, [skillId]: { found: false, markdown: null, files: [], error: error instanceof Error ? error.message : String(error) } }))
    }
  }

  const runInstall = async (targetAgent: string, row: { skillId: string; state: AgentCapabilitySkillState }) => {
    const key = `${envId}:${targetAgent}:${row.skillId}`
    setBusyKey(key)
    try {
      const result = await window.electronAPI.agentCapability.installSkill({ envId, scope, projectPath: scope === 'project' ? projectPath : undefined, agent: targetAgent, skillId: row.skillId })
      toast.success(result.noop ? t('settings.agentCapability.noopInstalled') : t('settings.agentCapability.done'))
      await loadMatrix()
    } catch (error) {
      toast.error(t('settings.agentCapability.errorTitle'), { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusyKey(null)
    }
  }

  const copyCommand = async (command: string) => {
    await navigator.clipboard.writeText(command)
    toast.success(t('settings.agentCapability.commandCopied'))
  }

  const envSelectOptions = envs.map((entry) => ({ value: entry.id, label: entry.label }))

  const terminalEntries = [
    { command: 'npm install -g yworkbench', note: t('settings.agentCapability.terminalInstallNote') },
    { command: 'yworkbench doctor --deep --json', note: t('settings.agentCapability.terminalDoctorNote') },
  ]

  return (
    <div className="flex max-w-[1040px] flex-col gap-8">
      <section className="surface-card rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">
              <Sparkles className="h-5 w-5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              {t('settings.agentCapability.matrixTitle')}
            </h2>
            <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agentCapability.matrixDescription')}</p>
          </div>
          <button type="button" className="quiet-control inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => void loadMatrix()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('settings.agentCapability.refresh')}
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
            {t('settings.agentCapability.environment')}
            <Select ariaLabel={t('settings.agentCapability.environment')} className="min-w-[180px]" value={envId} options={envSelectOptions} onChange={(value) => setEnvId(value)} />
          </span>
          <span className="flex items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
            {t('settings.agentCapability.scope')}
            <Select
              ariaLabel={t('settings.agentCapability.scope')}
              className="min-w-[130px]"
              value={scope}
              options={[
                { value: 'user', label: t('settings.agentCapability.scopeUser') },
                { value: 'project', label: t('settings.agentCapability.scopeProject') },
              ]}
              onChange={(value) => setScope(value as AgentCapabilityScope)}
            />
          </span>
          {scope === 'project' && <Select ariaLabel={t('settings.agentCapability.selectProject')} className="min-w-[220px]" value={projectPath} options={projectOptions.length > 0 ? projectOptions : [{ value: '', label: t('settings.agentCapability.selectProject'), disabled: true }]} onChange={setProjectPath} />}
        </div>

        <div className="mt-4 flex flex-col gap-3">
          {scope === 'project' && !projectPath && <p className="text-[13px] text-[color:var(--color-muted-foreground)]">{t('settings.agentCapability.projectRequired')}</p>}
          {matrixError && (
            <p className="flex items-start gap-2 rounded-[16px] bg-[color:var(--color-destructive)]/10 px-4 py-3 text-[13px] text-[color:var(--color-destructive)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} />
              <span>{matrixError}</span>
            </p>
          )}
          {!loading && !matrixError && (matrix?.targets.length ?? 0) === 0 && <p className="text-[13px] text-[color:var(--color-muted-foreground)]">{t('settings.agentCapability.empty')}</p>}
          {matrix?.targets.map((target) => {
            const command = `yworkbench skill status --agent ${target.agent} --scope ${matrix.scope}${matrix.scope === 'project' && matrix.projectRoot ? ` --project "${matrix.projectRoot}"` : ''}${matrix.envId !== 'windows' ? ` --env ${matrix.envId}` : ''} --json`
            return (
              <div key={target.agent} className="rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
                  <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{target.agent}</p>
                  {target.confidence === 'provisional' && (
                    <span className="rounded-full bg-[color:var(--color-muted)]/60 px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]" title={t('settings.agentCapability.provisionalHint')}>
                      provisional
                    </span>
                  )}
                  <span className="min-w-0 flex-1" />
                  <button type="button" className="quiet-control inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => void copyCommand(command)} title={command}>
                    <Copy className="h-3 w-3" />
                    {t('settings.agentCapability.copyCommand')}
                  </button>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[color:var(--color-muted-foreground)]">
                  <span className="inline-flex min-w-0 items-center gap-1">
                    {target.executablePath ? (
                      <>
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-[color:var(--color-accent)]" strokeWidth={2} />
                        <span className="truncate" title={target.executablePath}>
                          {t('settings.agentCapability.executableFound', { value: target.executablePath })}
                        </span>
                      </>
                    ) : (
                      <span>{t('settings.agentCapability.executableMissing')}</span>
                    )}
                  </span>
                  <span className="min-w-0 truncate" title={target.agentSkillDir}>
                    {target.agentSkillDir}
                  </span>
                </div>
                <div className="mt-2.5 flex flex-col">
                  {target.skills
                    .slice()
                    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state))
                    .map((row) => {
                      const key = `${target.agent}:${row.skillId}`
                      const expanded = expandedKey === key
                      const actionable = MUTABLE_STATES.includes(row.state) && row.state !== 'installed' && target.confidence === 'verified'
                      const busy = busyKey === `${matrix.envId}:${target.agent}:${row.skillId}`
                      const doc = docs[row.skillId]
                      const summary = row.summary ? (locale === 'zh-CN' ? row.summary.zh : row.summary.en) : null
                      return (
                        <div key={row.skillId} className={expanded ? 'rounded-[14px] bg-[color:var(--color-muted)]/30 px-3 py-1.5' : 'rounded-[14px] px-3 py-1.5 transition-colors hover:bg-[color:var(--color-muted)]/25'}>
                          <div role="button" tabIndex={0} className="flex w-full cursor-pointer flex-wrap items-center gap-2" onClick={() => void toggleSkill(target.agent, row.skillId)} onKeyDown={(event) => event.key === 'Enter' && void toggleSkill(target.agent, row.skillId)}>
                            <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${expanded ? 'rotate-0' : '-rotate-90'}`} strokeWidth={2} />
                            <span className="text-[13px] font-medium text-[color:var(--color-foreground)]">{row.skillId}</span>
                            <span className="text-[11px] text-[color:var(--color-muted-foreground)]">
                              v{row.manifestVersion}
                              {row.fileCount !== undefined ? ` · ${t('settings.agentCapability.fileCount', { count: row.fileCount })}` : ''}
                            </span>
                            <span className={`rounded-full px-2 py-0.5 text-[11px] ${stateBadgeClass(row.state)}`}>
                              {t(`settings.agentCapability.states.${row.state}`)}
                              {row.installedVersion && row.installedVersion !== row.manifestVersion ? ` ${row.installedVersion} → ${row.manifestVersion}` : ''}
                            </span>
                            {(row.changedCount > 0 || row.missingCount > 0 || row.extraCount > 0) && (
                              <span className="text-[11px] text-[color:var(--color-muted-foreground)]">
                                ±{row.changedCount} −{row.missingCount} +{row.extraCount}
                              </span>
                            )}
                            <span className="min-w-0 flex-1" />
                            {actionable ? (
                              <button
                                type="button"
                                className="quiet-control inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-primary)]/10 disabled:opacity-50"
                                disabled={busy}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void runInstall(target.agent, row)
                                }}
                              >
                                {busy ? <RefreshCw className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                                {row.state === 'not_installed' ? t('settings.agentCapability.install') : t('settings.agentCapability.update')}
                              </button>
                            ) : (
                              !MUTABLE_STATES.includes(row.state) && <span className="shrink-0 text-[11px] text-[color:var(--color-muted-foreground)]">{t('settings.agentCapability.protected')}</span>
                            )}
                          </div>
                          {summary && !expanded && <p className="mt-0.5 truncate pl-5 text-[12px] text-[color:var(--color-muted-foreground)]">{summary}</p>}
                          {expanded && (
                            <div className="mt-2 flex flex-col gap-2 rounded-[12px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover,var(--color-card))] px-3 py-2.5">
                              {summary && <p className="text-[12px] leading-5 text-[color:var(--color-muted-foreground)]">{summary}</p>}
                              {doc === 'loading' || doc === undefined ? (
                                <p className="flex items-center gap-1.5 text-[12px] text-[color:var(--color-muted-foreground)]">
                                  <RefreshCw className="h-3 w-3 animate-spin" />
                                  {t('settings.agentCapability.docLoading')}
                                </p>
                              ) : doc.found && doc.markdown ? (
                                <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap break-words rounded-[10px] bg-[color:var(--color-muted)]/40 px-3 py-2.5 font-mono text-[11.5px] leading-5 text-[color:var(--color-foreground)]">{doc.markdown}</pre>
                              ) : (
                                <p className="text-[12px] text-[color:var(--color-muted-foreground)]">{doc.error ?? t('settings.agentCapability.docMissing')}</p>
                              )}
                              {doc && doc !== 'loading' && doc.files.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('settings.agentCapability.filesLabel')}</span>
                                  {doc.files.map((pattern) => (
                                    <code key={pattern} className="rounded-full bg-[color:var(--color-muted)]/50 px-2 py-0.5 font-mono text-[10.5px] text-[color:var(--color-muted-foreground)]">
                                      {pattern}
                                    </code>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                </div>
              </div>
            )
          })}
          {matrix && (
            <p className="text-[11px] text-[color:var(--color-muted-foreground)]">
              {t('settings.agentCapability.skillsRoot')}: {matrix.skillsRoot}
            </p>
          )}
        </div>
      </section>

      <section className="surface-card rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
        <h2 className="flex items-center gap-2 text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">
          <Terminal className="h-5 w-5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
          {t('settings.agentCapability.terminalTitle')}
        </h2>
        <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agentCapability.terminalDescription')}</p>
        <div className="mt-3 flex flex-col gap-2">
          {(cliPackage?.ready ? [{ command: cliPackage.command, note: t('settings.agentCapability.terminalLocalNote') }] : []).concat(terminalEntries).map((entry) => (
            <div key={entry.command} className="flex items-center gap-2 rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-4 py-3">
              <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[color:var(--color-foreground)]" title={entry.command}>
                {entry.command}
              </code>
              <span className="hidden shrink-0 text-[11px] text-[color:var(--color-muted-foreground)] sm:inline">{entry.note}</span>
              <button type="button" className="quiet-control inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => void copyCommand(entry.command)} title={entry.command}>
                <Copy className="h-3 w-3" />
                {t('settings.agentCapability.copyCommand')}
              </button>
            </div>
          ))}
          {cliPackage && !cliPackage.ready && (
            <p className="flex items-start gap-1.5 text-[11.5px] leading-5 text-[color:var(--color-destructive)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              {t('settings.agentCapability.terminalLocalMissing', { missing: cliPackage.missing ?? cliPackage.dir })}
            </p>
          )}
        </div>
      </section>
    </div>
  )
}
