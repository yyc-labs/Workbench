import type { LucideIcon } from 'lucide-react'

export type SettingsTabItem = {
  id: string
  label: string
  icon?: LucideIcon
}

type SettingsTabSwitcherProps = {
  tabs: SettingsTabItem[]
  active: string
  onSelect: (id: string) => void
}

function SettingsTabSwitcher({ tabs, active, onSelect }: SettingsTabSwitcherProps) {
  return (
    <div className="quiet-control inline-flex flex-wrap rounded-full p-1 gap-1">
      {tabs.map((tab) => {
        const Icon = tab.icon
        const selected = active === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelect(tab.id)}
            aria-current={selected ? 'true' : undefined}
            className={`button-interactive flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-all ${selected ? 'bg-[color:var(--color-card)] text-[color:var(--color-foreground)] shadow-sm' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
          >
            {Icon ? <Icon className="h-4 w-4" strokeWidth={1.8} /> : null}
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}

export { SettingsTabSwitcher }
