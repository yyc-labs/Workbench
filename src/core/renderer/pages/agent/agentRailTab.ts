import { useCallback, useState } from 'react'

export type AgentRailTab = 'changes' | 'outputs' | 'files' | 'requirements'

export const AGENT_RAIL_TABS: readonly AgentRailTab[] = ['changes', 'outputs', 'files', 'requirements']

const STORAGE_KEY = 'app:agent-rail-tab'

function readStoredTab(): AgentRailTab {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return AGENT_RAIL_TABS.includes(raw as AgentRailTab) ? (raw as AgentRailTab) : 'changes'
  } catch {
    return 'changes'
  }
}

/**
 * 右 rail 当前 tab：受控 + localStorage 记忆。
 * 必须在页面层持有——折叠时 rail children 不挂载，放组件内部会丢。
 */
export function useAgentRightRailTab(): [AgentRailTab, (tab: AgentRailTab) => void] {
  const [tab, setTab] = useState<AgentRailTab>(readStoredTab)
  const update = useCallback((next: AgentRailTab) => {
    setTab(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // 隐私模式等场景下 localStorage 不可写，忽略即可
    }
  }, [])
  return [tab, update]
}
