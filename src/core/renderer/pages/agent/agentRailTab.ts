import { useCallback, useState } from 'react'

/** 右栏 tab：概览（需求/产出/审阅分区）、工作区文件、实时 Shell 池与共用浏览器。 */
export type AgentRailTab = 'overview' | 'files' | 'shell' | 'browser'

export const AGENT_RAIL_TABS: readonly AgentRailTab[] = ['overview', 'files', 'shell', 'browser']

const STORAGE_KEY = 'app:agent-rail-tab'

/** 旧的 changes/outputs/requirements 统一并入 overview，files / shell 保持不变。 */
function readStoredTab(): AgentRailTab {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    return stored === 'files' || stored === 'shell' || stored === 'browser' ? stored : 'overview'
  } catch {
    return 'overview'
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
