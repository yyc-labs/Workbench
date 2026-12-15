import { FolderOpen, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AgentRuntimeAcpAgentConfig } from '../../../shared/types'
import { ModalShell } from '../../components/ModalShell'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Textarea } from '../../components/ui/textarea'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { type AcpAgentsImportResult, acpAgentIdFor, mergeAcpAgents, parseAcpAgentsJson } from './acpAgentImport'

type AcpAgentDraft = {
  id: string | null
  label: string
  command: string
  argsText: string
  envText: string
  defaultModeId: string
  enableV2: boolean
}

function emptyDraft(): AcpAgentDraft {
  return { id: null, label: '', command: '', argsText: '', envText: '', defaultModeId: '', enableV2: false }
}

function draftFromAgent(agent: AgentRuntimeAcpAgentConfig): AcpAgentDraft {
  const envText = Object.entries(agent.env ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
  return {
    id: agent.id,
    label: agent.label,
    command: agent.command,
    argsText: (agent.args ?? []).join('\n'),
    envText,
    defaultModeId: agent.defaultModeId ?? '',
    enableV2: agent.enableV2 === true,
  }
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of splitLines(text)) {
    const index = line.indexOf('=')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    if (!key) continue
    env[key] = line.slice(index + 1).trim()
  }
  return env
}

/** 设置 → Agent → ACP 里的自定义 Agent（对齐 Zed `agent_servers`）：内置固定，这里只做追加。 */
export function SettingsAcpCustomAgents() {
  const { t } = useI18n()
  const runtimeAgents = useAppStore((s) => s.agentRuntimeAgents)
  const agents = useAppStore((s) => s.agentRuntimeCustomAgents)
  const configPath = useAppStore((s) => s.agentRuntimeCustomAgentsPath)
  const loadCustomAgents = useAppStore((s) => s.loadAgentRuntimeCustomAgents)
  const saveAgents = useAppStore((s) => s.setAgentRuntimeAcpAgents)
  const [draft, setDraft] = useState<AcpAgentDraft | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AgentRuntimeAcpAgentConfig | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void loadCustomAgents()
  }, [loadCustomAgents])

  const revealConfigFile = () => {
    if (!configPath) return
    const separator = Math.max(configPath.lastIndexOf('/'), configPath.lastIndexOf('\\'))
    void window.electronAPI.openFolder(separator > 0 ? configPath.slice(0, separator) : configPath, configPath)
  }

  const takenIds = [...runtimeAgents.map((agent) => agent.agentId), ...agents.map((agent) => agent.id)]
  const probeOf = (agentId: string) => runtimeAgents.find((agent) => agent.agentId === agentId)

  const persist = async (next: AgentRuntimeAcpAgentConfig[], options: { silent?: boolean } = {}): Promise<boolean> => {
    setSaving(true)
    try {
      await saveAgents(next)
      if (!options.silent) toast.success(t('settings.agents.acp.custom.saved'))
      return true
    } catch {
      toast.error(t('settings.agents.acp.custom.saveFailed'))
      return false
    } finally {
      setSaving(false)
    }
  }

  const commitDraft = async () => {
    if (!draft) return
    const label = draft.label.trim()
    const command = draft.command.trim()
    if (!label || !command) {
      toast.error(t('settings.agents.acp.custom.required'))
      return
    }
    const args = splitLines(draft.argsText)
    const env = parseEnv(draft.envText)
    const defaultModeId = draft.defaultModeId.trim()
    const entry: AgentRuntimeAcpAgentConfig = {
      id: draft.id ?? acpAgentIdFor(label, takenIds),
      label,
      command,
      ...(args.length ? { args } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(defaultModeId ? { defaultModeId } : {}),
      ...(draft.enableV2 ? { enableV2: true } : {}),
    }
    const next = draft.id ? agents.map((agent) => (agent.id === draft.id ? entry : agent)) : [...agents, entry]
    if (await persist(next)) setDraft(null)
  }

  const removeAgent = async (agent: AgentRuntimeAcpAgentConfig) => {
    setDeleteTarget(null)
    await persist(agents.filter((item) => item.id !== agent.id))
  }

  const toggleAgent = async (agent: AgentRuntimeAcpAgentConfig) => {
    await persist(agents.map((item) => (item.id === agent.id ? { ...item, ...(item.disabled ? { disabled: undefined } : { disabled: true }) } : item)))
  }

  const runImport = async () => {
    const result: AcpAgentsImportResult = parseAcpAgentsJson(importText, takenIds)
    if (!result.ok) {
      toast.error(t(result.code === 'invalid-json' ? 'settings.agents.acp.custom.importInvalidJson' : 'settings.agents.acp.custom.importNoAgents'))
      return
    }
    if (await persist(mergeAcpAgents(agents, result.agents), { silent: true })) {
      setImportOpen(false)
      setImportText('')
      toast.success(t('settings.agents.acp.custom.imported', { value: result.agents.length }))
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.title')}</div>
          <div className="mt-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.hint')}</div>
          {configPath ? (
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
              <span className="truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]" title={configPath}>
                {configPath}
              </span>
              <Button variant="ghost" size="sm" className="h-6 shrink-0 px-1.5" onClick={revealConfigFile} aria-label={t('settings.agents.acp.custom.revealFile')}>
                <FolderOpen className="h-3 w-3" />
              </Button>
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
            <Upload className="h-3.5 w-3.5" />
            {t('settings.agents.acp.custom.import')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDraft(emptyDraft())}>
            <Plus className="h-3.5 w-3.5" />
            {t('settings.agents.acp.custom.add')}
          </Button>
        </div>
      </div>

      {agents.length === 0 ? (
        <p className="rounded-[14px] border border-dashed px-3 py-3 text-center text-xs text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
          {t('settings.agents.acp.custom.empty')}
        </p>
      ) : (
        <div className="space-y-1.5">
          {agents.map((agent) => {
            const probe = probeOf(agent.id)
            const status = agent.disabled ? t('settings.agents.acp.custom.disabled') : probe?.available ? `ACP${probe.version ? ` · v${probe.version}` : ''}` : (probe?.errorCode ?? t('settings.agents.acp.unavailable'))
            return (
              <div key={agent.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border px-3 py-2.5" style={{ borderColor: 'var(--color-border)' }}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-[color:var(--color-foreground)]">{agent.label}</span>
                    <span className="font-mono text-[9px] text-[color:var(--color-muted-foreground)]">{agent.id}</span>
                    <span className={`text-[9px] ${agent.disabled || !probe?.available ? 'text-[color:var(--color-warning)]' : 'text-[color:var(--color-muted-foreground)]'}`}>{status}</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">
                    {agent.command}
                    {(agent.args ?? []).join(' ')}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button variant="ghost" size="sm" onClick={() => void toggleAgent(agent)} disabled={saving}>
                    {agent.disabled ? t('settings.agents.acp.custom.enable') : t('settings.agents.acp.custom.disable')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setDraft(draftFromAgent(agent))} disabled={saving} aria-label={t('settings.agents.acp.custom.edit')}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(agent)} disabled={saving} aria-label={t('settings.agents.acp.custom.delete')}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <ModalShell open={Boolean(draft)} onClose={() => setDraft(null)} widthClassName="max-w-[560px]" ariaLabel={t('settings.agents.acp.custom.title')}>
        {draft ? (
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{draft.id ? t('settings.agents.acp.custom.editTitle') : t('settings.agents.acp.custom.addTitle')}</h3>
              <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.formHint')}</p>
            </div>
            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.name')}</span>
              <Input textSize="sm" className="h-9" value={draft.label} placeholder={t('settings.agents.acp.custom.namePlaceholder')} onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.command')}</span>
              <Input textSize="sm" className="h-9 font-mono" value={draft.command} placeholder={t('settings.agents.acp.custom.commandPlaceholder')} onChange={(event) => setDraft({ ...draft, command: event.target.value })} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.args')}</span>
                <Textarea textSize="xs" className="min-h-20 font-mono" value={draft.argsText} placeholder="--acp" onChange={(event) => setDraft({ ...draft, argsText: event.target.value })} />
                <span className="block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.argsHint')}</span>
              </div>
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.env')}</span>
                <Textarea textSize="xs" className="min-h-20 font-mono" value={draft.envText} placeholder="KEY=value" onChange={(event) => setDraft({ ...draft, envText: event.target.value })} />
                <span className="block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.envHint')}</span>
              </div>
            </div>
            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.defaultMode')}</span>
              <Input textSize="sm" className="h-9 font-mono" value={draft.defaultModeId} placeholder="auto" onChange={(event) => setDraft({ ...draft, defaultModeId: event.target.value })} />
              <span className="block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.defaultModeHint')}</span>
            </div>
            <label className="flex items-start gap-2 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">
              <input type="checkbox" className="mt-1" checked={draft.enableV2} onChange={(event) => setDraft({ ...draft, enableV2: event.target.checked })} />
              {t('settings.agents.acp.custom.enableV2Hint')}
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setDraft(null)} disabled={saving}>
                {t('common.cancel')}
              </Button>
              <Button size="sm" loading={saving} onClick={() => void commitDraft()}>
                {t('settings.agents.acp.custom.save')}
              </Button>
            </div>
          </div>
        ) : null}
      </ModalShell>

      <ModalShell open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} widthClassName="max-w-[460px]" ariaLabel={t('settings.agents.acp.custom.deleteTitle')}>
        <div className="space-y-5">
          <div>
            <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.deleteTitle')}</h3>
            <p className="mt-1 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.deleteDescription', { agent: deleteTarget?.label ?? '' })}</p>
            <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.deleteKeepHistory')}</p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" size="sm" onClick={() => deleteTarget && void removeAgent(deleteTarget)}>
              {t('settings.agents.acp.custom.delete')}
            </Button>
          </div>
        </div>
      </ModalShell>

      <ModalShell open={importOpen} onClose={() => setImportOpen(false)} widthClassName="max-w-[560px]" ariaLabel={t('settings.agents.acp.custom.importTitle')}>
        <div className="space-y-4">
          <div>
            <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settings.agents.acp.custom.importTitle')}</h3>
            <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settings.agents.acp.custom.importHint')}</p>
          </div>
          <Textarea textSize="xs" className="min-h-40 font-mono" value={importText} placeholder={t('settings.agents.acp.custom.importPlaceholder')} onChange={(event) => setImportText(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setImportOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" loading={saving} disabled={!importText.trim()} onClick={() => void runImport()}>
              {t('settings.agents.acp.custom.importAction')}
            </Button>
          </div>
        </div>
      </ModalShell>
    </div>
  )
}
