import { Bot, Boxes, ChevronDown, KeyRound, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { AiEnvironmentConfig, AiExecutionMode, Capability, ClaudeRuntimeProfile } from '../../../shared/types'
import { useI18n } from '../../i18n'
import { SettingsAgentInstallCommandsPanel } from './SettingsAgentInstallCommandsPanel'
import { SettingsAiRuntimePanel } from './SettingsAiRuntimePanel'
import { SettingsCodexPanel } from './SettingsCodexPanel'
import { SettingsRuntimeAgentsPanel } from './SettingsRuntimeAgentsPanel'

type AgentsSection = 'claude' | 'codex' | 'acp'

type SettingsAgentsPanelProps = {
  capability: Capability | null
  mode?: AiExecutionMode
  aiEnvironment?: AiEnvironmentConfig
  profiles: ClaudeRuntimeProfile[]
  activeProfileId?: string
  onProfilesSave: (profiles: ClaudeRuntimeProfile[], activeProfileId: string) => Promise<void>
  initialTab?: AgentsSection
}

type CompactSectionProps = {
  open: boolean
  onToggle: () => void
  icon: LucideIcon
  title: string
  description: string
  children: ReactNode
}

function CompactSection({ open, onToggle, icon: Icon, title, description, children }: CompactSectionProps) {
  return (
    <section className="surface-card overflow-hidden rounded-[24px] border" style={{ borderColor: 'var(--color-border)' }}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="button-interactive flex w-full items-center gap-3 px-5 py-4 text-left">
        <span className="quiet-control flex h-8 w-8 shrink-0 items-center justify-center rounded-[12px]">
          <Icon className="h-4 w-4 text-[color:var(--color-primary)]" strokeWidth={1.8} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-[color:var(--color-foreground)]">{title}</span>
          <span className="mt-0.5 block truncate text-xs text-[color:var(--color-muted-foreground)]">{description}</span>
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.8} />
      </button>
      {open && (
        <div className="border-t px-5 py-5" style={{ borderColor: 'var(--color-border)' }}>
          {children}
        </div>
      )}
    </section>
  )
}

function SettingsAgentsPanel({ capability, mode, aiEnvironment, profiles, activeProfileId, onProfilesSave, initialTab = 'claude' }: SettingsAgentsPanelProps) {
  const { t } = useI18n()
  const [openSection, setOpenSection] = useState<AgentsSection | null>(initialTab)

  return (
    <div className="space-y-4">
      <div>
        <p className="section-label mb-2">{t('settings.agents.kicker')}</p>
        <h2 className="text-[26px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">{t('settings.agents.title')}</h2>
        <p className="mt-1.5 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.agents.description')}</p>
      </div>

      <CompactSection open={openSection === 'claude'} onToggle={() => setOpenSection((current) => (current === 'claude' ? null : 'claude'))} icon={Bot} title={t('settings.agents.tabs.claude')} description={t('settings.agents.claudeSummary')}>
        <SettingsAiRuntimePanel capability={capability} mode={mode} aiEnvironment={aiEnvironment} profiles={profiles} activeProfileId={activeProfileId} onProfilesSave={onProfilesSave} embedded />
      </CompactSection>

      <CompactSection open={openSection === 'codex'} onToggle={() => setOpenSection((current) => (current === 'codex' ? null : 'codex'))} icon={KeyRound} title={t('settings.agents.tabs.codex')} description={t('settings.agents.codexSummary')}>
        <SettingsCodexPanel capability={capability} embedded />
      </CompactSection>

      <CompactSection open={openSection === 'acp'} onToggle={() => setOpenSection((current) => (current === 'acp' ? null : 'acp'))} icon={Boxes} title={t('settings.agents.acp.title')} description={t('settings.agents.acp.summary')}>
        <SettingsRuntimeAgentsPanel />
      </CompactSection>

      <div className="[&>section]:rounded-[24px]">
        <SettingsAgentInstallCommandsPanel />
      </div>
    </div>
  )
}

export { SettingsAgentsPanel }
