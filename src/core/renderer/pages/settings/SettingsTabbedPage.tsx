import { useEffect, useState, type ReactNode } from 'react'
import { SettingsTabSwitcher, type SettingsTabItem } from './SettingsTabSwitcher'

type SettingsTabbedPageProps = {
  tabs: SettingsTabItem[]
  initialTab?: string
  tabPanels: Record<string, ReactNode>
}

function SettingsTabbedPage({ tabs, initialTab, tabPanels }: SettingsTabbedPageProps) {
  const fallbackTab = tabs[0]?.id ?? ''
  const [activeTab, setActiveTab] = useState(initialTab && tabs.some((tab) => tab.id === initialTab) ? initialTab : fallbackTab)

  useEffect(() => {
    if (initialTab && tabs.some((tab) => tab.id === initialTab)) {
      setActiveTab(initialTab)
    }
  }, [initialTab, tabs])

  return (
    <div className="space-y-8">
      <SettingsTabSwitcher tabs={tabs} active={activeTab} onSelect={setActiveTab} />
      {tabPanels[activeTab] ?? null}
    </div>
  )
}

export { SettingsTabbedPage }
