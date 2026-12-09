import { Bot, Boxes, FileText, HardDrive, Info, Keyboard, MonitorSmartphone, Palette, Router, Sparkles, Terminal as TerminalIcon, Wrench } from 'lucide-react'
import { useI18n } from '../../i18n'
import { SETTINGS_GROUPS, type Section } from './settings.types'

type SettingsSidebarProps = {
  active: Section
  onSelect: (section: Section) => void
}

function SettingsSidebar({ active, onSelect }: SettingsSidebarProps) {
  const { t, getSettingsSectionLabel } = useI18n()
  const icons: Record<Section, React.ComponentType<{ className?: string; strokeWidth?: string | number }>> = {
    general: Palette,
    shortcuts: Keyboard,
    agents: Bot,
    models: Router,
    features: Sparkles,
    runtime: Wrench,
    transcripts: FileText,
    extensions: Boxes,
    data: HardDrive,
    logs: TerminalIcon,
    about: Info,
    remote: MonitorSmartphone,
  }
  const groupLabels: Record<(typeof SETTINGS_GROUPS)[number]['key'], string> = {
    basic: t('settings.groups.basic'),
    ai: t('settings.groups.ai'),
    workspace: t('settings.groups.workspace'),
    system: t('settings.groups.system'),
  }

  const renderItem = (section: Section) => {
    const Icon = icons[section]
    const selected = active === section

    return (
      <button
        key={section}
        onClick={() => onSelect(section)}
        aria-current={selected ? 'page' : undefined}
        className={`button-interactive settings-sidebar-item flex min-h-[40px] w-full items-center gap-2.5 rounded-[14px] px-3.5 py-2 text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          selected ? 'is-active bg-[color:var(--color-card)] text-[color:var(--color-foreground)] shadow-sm' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'
        }`}
      >
        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{getSettingsSectionLabel(section)}</span>
      </button>
    )
  }

  return (
    <nav className="quiet-control flex max-h-full min-h-0 w-56 shrink-0 flex-col gap-5 overflow-y-auto rounded-[26px] p-3">
      {SETTINGS_GROUPS.map((group) => (
        <div key={group.key} className="flex flex-col gap-1">
          <p className="section-label px-3.5 pt-1 pb-1">{groupLabels[group.key]}</p>
          {group.sections.map(renderItem)}
        </div>
      ))}
    </nav>
  )
}

export { SettingsSidebar }
