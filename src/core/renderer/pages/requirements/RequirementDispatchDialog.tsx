import { ChevronDown, ClipboardCopy, RefreshCw, Send } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BUILTIN_AGENT_LAUNCH_IDS, builtinAgentLaunchTemplate } from '../../../shared/agentHistory/agentLaunch'
import { REQUIREMENT_LOCAL_AGENT_ID } from '../../../shared/requirement/requirement.rules'
import type { AiRuntimeProfile } from '../../../shared/types'
import type { Requirement, RequirementDispatchResult } from '../../../shared/types/requirement'
import { ModalShell } from '../../components/ModalShell'
import { Combobox, type ComboboxOption } from '../../components/ui/combobox'
import type { InterpolationValues } from '../../i18n/messages'

type RequirementDispatchDialogProps = {
  open: boolean
  requirement: Requirement | null
  prompt: string
  loadingPrompt: boolean
  profiles: AiRuntimeProfile[]
  /** provider id → 是否在本项目落点环境探测到；缺省视为可用（探测未回来前不置灰）。 */
  providerAvailability: Record<string, boolean>
  projects: Array<{ id: string; name: string }>
  defaultAgent: string
  /** 全局配置的默认 Agent；未设置时为空串。 */
  configuredDefaultAgent: string
  defaultProjectId: string
  busy: boolean
  result: RequirementDispatchResult | null
  /** 内置 Agent 通道是否可用（开启且至少有一个可用模型）。 */
  localAgentAvailable: boolean
  /** 内置 Agent 当前模型展示名，仅用于胶囊副标。 */
  localAgentModelName: string | null
  onRefreshPrompt: () => void
  onCopy: (prompt: string) => void
  onDispatch: (args: { agent: string; targetProjectId: string }) => Promise<void>
  onOpenLocalAgentSession: (threadId: string) => void
  onSetDefaultAgent: (agent: string) => void
  onClose: () => void
  t: (key: string, values?: InterpolationValues) => string
}

/**
 * 派发弹窗：prompt 默认只读（避免误改），可复制；确认才真正拉起 agent。
 * Agent 优先走内置拉起模板（help 推导的固定拉起方式，选中即命中模板）；
 * 自定义配置档里非 provider 的命令保留为兜底组。
 * 常用 Agent 可以固化成全局默认，弹窗里仍可临时改选。
 */
export function RequirementDispatchDialog({
  open,
  requirement,
  prompt,
  loadingPrompt,
  profiles,
  providerAvailability,
  projects,
  defaultAgent,
  configuredDefaultAgent,
  defaultProjectId,
  busy,
  result,
  localAgentAvailable,
  localAgentModelName,
  onRefreshPrompt,
  onCopy,
  onDispatch,
  onOpenLocalAgentSession,
  onSetDefaultAgent,
  onClose,
  t,
}: RequirementDispatchDialogProps) {
  const [agent, setAgent] = useState(defaultAgent)
  const [targetProjectId, setTargetProjectId] = useState(defaultProjectId)
  const [customExpanded, setCustomExpanded] = useState(false)

  // 整串命中内置拉起模板的配置档不再重复出现在自定义组（如 command 恰好是 'claude'）。
  const customNames = [...new Set(profiles.map((profile) => profile.command || profile.cli || 'claude'))].filter((name) => !builtinAgentLaunchTemplate(name))
  const projectOptions: ComboboxOption[] = projects.length > 1 ? projects.map((project) => ({ value: project.id, label: project.name })) : []
  const isAvailable = (id: string) => (id === REQUIREMENT_LOCAL_AGENT_ID ? localAgentAvailable : providerAvailability[id] !== false)
  const knownOptions = [REQUIREMENT_LOCAL_AGENT_ID, ...BUILTIN_AGENT_LAUNCH_IDS, ...customNames]
  // 没配置默认值时沿用「第一个可用的内置 CLI」，避免内置 Agent 悄悄改变既有默认；都不可用时再落到内置 Agent。
  const firstAvailableProvider = BUILTIN_AGENT_LAUNCH_IDS.find((id) => isAvailable(id))
  const preferredDefaultAgent = configuredDefaultAgent && knownOptions.includes(configuredDefaultAgent) && isAvailable(configuredDefaultAgent) ? configuredDefaultAgent : (firstAvailableProvider ?? (localAgentAvailable ? REQUIREMENT_LOCAL_AGENT_ID : defaultAgent))

  useEffect(() => {
    if (!open) return
    setAgent(preferredDefaultAgent)
    setTargetProjectId(defaultProjectId)
    setCustomExpanded(false)
  }, [open, preferredDefaultAgent, defaultProjectId])

  const renderPill = (value: string, label: string, options?: { disabled?: boolean; disabledHint?: string; sublabel?: string | null }) => {
    const isDefault = value === preferredDefaultAgent
    const selected = agent === value
    return (
      <span key={value} className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => setAgent(value)}
          disabled={options?.disabled}
          title={options?.disabled ? options.disabledHint : label}
          aria-label={options?.disabled ? `${label} · ${options.disabledHint ?? ''}` : label}
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors ${selected ? 'bg-primary text-white' : 'bg-[color:var(--color-muted)] text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'} ${options?.disabled ? 'cursor-not-allowed opacity-45' : ''}`}
        >
          {label}
          {options?.sublabel && <span className={`max-w-[120px] truncate text-[10px] ${selected ? 'text-white/70' : 'opacity-70'}`}>{options.sublabel}</span>}
          {options?.disabled && <span className="text-[10px] opacity-80">{options.disabledHint}</span>}
          {isDefault && <span className={`rounded-full px-1.5 py-px text-[10px] ${selected ? 'bg-white/25 text-white' : 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]'}`}>{t('requirement.dispatch.defaultBadge')}</span>}
        </button>
        {!isDefault && !options?.disabled && (
          <button type="button" onClick={() => onSetDefaultAgent(value)} title={t('requirement.dispatch.setDefault')} className="text-[11px] text-[color:var(--color-muted-foreground)] underline-offset-2 transition-colors hover:text-[color:var(--color-foreground)] hover:underline">
            {t('requirement.dispatch.setDefault')}
          </button>
        )}
      </span>
    )
  }

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[760px]" ariaLabel={t('requirement.dispatch.title')}>
      <div className="flex max-h-[78vh] flex-col gap-4 p-5">
        <div className="shrink-0">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('requirement.dispatch.title')}</h3>
          {requirement && <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{requirement.title}</p>}
        </div>

        <div className="shrink-0 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.dispatch.agent')}</h4>
            <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('requirement.dispatch.defaultHint')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {renderPill(REQUIREMENT_LOCAL_AGENT_ID, t('requirement.dispatch.localAgent'), localAgentAvailable ? { sublabel: localAgentModelName } : { disabled: true, disabledHint: t('requirement.dispatch.localAgentUnavailable') })}
            {BUILTIN_AGENT_LAUNCH_IDS.map((id) => renderPill(id, id, isAvailable(id) ? undefined : { disabled: true, disabledHint: t('requirement.dispatch.unavailable') }))}
          </div>
          {agent === REQUIREMENT_LOCAL_AGENT_ID && <p className="text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.dispatch.localAgentHint')}</p>}
          {customNames.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.dispatch.customSection')}</h4>
                <button type="button" onClick={() => setCustomExpanded((v) => !v)} className="inline-flex items-center gap-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]">
                  {customExpanded ? t('requirement.dispatch.customToggleCollapse') : t('requirement.dispatch.customToggle', { count: customNames.length })}
                  <ChevronDown className={`h-3 w-3 transition-transform duration-200 ${customExpanded ? 'rotate-180' : ''}`} />
                </button>
              </div>
              {customExpanded ? (
                <div className="flex flex-wrap items-center gap-1.5">{customNames.map((name) => renderPill(name, name))}</div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {customNames.includes(agent) && renderPill(agent, agent)}
                  {!customNames.includes(agent) && (
                    <button type="button" onClick={() => setCustomExpanded(true)} className="inline-flex items-center gap-1.5 rounded-full bg-[color:var(--color-muted)] px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]">
                      {t('requirement.dispatch.customSection')}
                      <span className="text-[10px] opacity-80">{customNames.length}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {projectOptions.length > 0 && (
          <div className="shrink-0 space-y-2">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.dispatch.target')}</h4>
            <Combobox
              ariaLabel={t('requirement.dispatch.target')}
              value={targetProjectId}
              options={projectOptions}
              onChange={setTargetProjectId}
              editable="open"
              clearSearchOnClose
              inputPlaceholder={t('requirement.dispatch.targetSearch')}
              emptyText={t('requirement.dispatch.noMatch')}
              className="w-[320px]"
              textSize={12}
              inputClassName="h-8 rounded-full px-3 pr-9"
              triggerClassName="h-8 rounded-full px-3 pr-9"
              contentClassName="surface-card rounded-[14px] p-1"
              optionClassName="rounded-[10px] px-2.5 py-1.5"
              renderDisplayValue={(option) => (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate">{option?.label || t('requirement.dispatch.target')}</span>
                  {targetProjectId === defaultProjectId && <span className="shrink-0 rounded-full bg-[color:var(--color-primary)]/12 px-1.5 py-px text-[10px] text-[color:var(--color-primary)]">{t('requirement.dispatch.currentBadge')}</span>}
                </span>
              )}
            />
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex shrink-0 items-center justify-between">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.dispatch.preview')}</h4>
            <button type="button" onClick={onRefreshPrompt} disabled={loadingPrompt} className="inline-flex items-center gap-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]">
              {loadingPrompt ? <RefreshCw className="h-3 w-3 animate-spin" /> : <ClipboardCopy className="h-3 w-3" />}
              {t('requirement.dispatch.refresh')}
            </button>
          </div>
          <pre className="min-h-[160px] max-h-[300px] flex-1 overflow-auto whitespace-pre-wrap rounded-xl bg-[color:var(--color-muted)]/45 px-3 py-2 text-[11px] leading-relaxed text-[color:var(--color-foreground)]">{prompt}</pre>
          {result && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <p className={`text-[11px] leading-relaxed ${result.ok ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-warning)]'}`}>
                {result.ok ? (result.mechanism === 'local-agent' ? t('requirement.dispatch.localAgentOk') : t('requirement.dispatch.ok')) : `${t('requirement.dispatch.failed')} ${result.error ?? ''}`}
              </p>
              {result.ok && result.threadId && (
                <button type="button" onClick={() => result.threadId && onOpenLocalAgentSession(result.threadId)} className="inline-flex items-center gap-1 text-[11px] text-[color:var(--color-primary)] hover:underline">
                  {t('requirement.dispatch.openAgentSession')}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
            {t('common.close')}
          </button>
          <button type="button" onClick={() => onCopy(prompt)} disabled={!prompt} className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3.5 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-50">
            <ClipboardCopy className="h-3.5 w-3.5" />
            {t('requirement.action.copyPrompt')}
          </button>
          <button
            type="button"
            onClick={() => void onDispatch({ agent, targetProjectId })}
            disabled={busy || !prompt}
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {agent === REQUIREMENT_LOCAL_AGENT_ID ? t('requirement.dispatch.confirmLocalAgent') : t('requirement.dispatch.confirm')}
          </button>
        </div>
      </div>
    </ModalShell>
  )
}
