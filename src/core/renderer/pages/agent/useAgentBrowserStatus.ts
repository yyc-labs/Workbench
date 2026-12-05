import { useEffect, useState } from 'react'
import type { LocalAgentBrowserStatus, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'

/** 某会话下的浏览器标签页：布局与浏览器条共用同一份判定，避免两边口径不一致。 */
export function selectThreadBrowserTabs(status: LocalAgentBrowserStatus | null, threadId: string | null): LocalAgentBrowserTabInfo[] {
  if (!status || !threadId) return []
  return status.tabs.filter((tab) => tab.threadId === threadId)
}

/**
 * 订阅 Agent 浏览器快照：主进程推送即更新。
 * 页面只订阅一次再向下透传——输入框上方的面板区要先知道「有没有本会话标签页」才能决定排布。
 */
export function useAgentBrowserStatus(): LocalAgentBrowserStatus | null {
  const [status, setStatus] = useState<LocalAgentBrowserStatus | null>(null)

  useEffect(() => {
    let disposed = false
    void window.electronAPI
      .getBrowserAgentStatus()
      .then((snapshot) => {
        if (!disposed) setStatus(snapshot)
      })
      .catch(() => undefined)
    const dispose = window.electronAPI.onBrowserAgentStatus((snapshot) => {
      if (!disposed) setStatus(snapshot)
    })
    return () => {
      disposed = true
      dispose()
    }
  }, [])

  return status
}
