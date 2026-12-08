import { Globe } from 'lucide-react'
import type { LocalAgentBrowserStatus, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'
import { useI18n } from '../../i18n'
import { openBrowserInAgentRail } from '../../lib/browserPanelEvents'
import { useAppStore } from '../../stores/appStore'
import { selectThreadBrowserTabs } from './useAgentBrowserStatus'

function hostOf(tab: LocalAgentBrowserTabInfo): string {
  try {
    return new URL(tab.url).host || tab.url
  } catch {
    return tab.url
  }
}

type AgentBrowserPillProps = {
  threadId: string | null
  /** 页面统一订阅的浏览器快照：宽度与可见性由外层面板区决定，这里只渲染。 */
  status: LocalAgentBrowserStatus | null
}

/** 当前会话有 Agent 标签页时显示浏览器状态与聚焦入口；页面本体在共用内嵌浏览器视图里。 */
export function AgentBrowserPill({ threadId, status }: AgentBrowserPillProps) {
  const { t } = useI18n()
  const setActiveTab = useAppStore((s) => s.setActiveBrowserPanelTab)
  const focusThreadId = useAppStore((s) => s.browserPanelFocusThreadId)
  const startFocus = useAppStore((s) => s.startBrowserPanelFocus)
  const stopFocus = useAppStore((s) => s.stopBrowserPanelFocus)

  const tabs = selectThreadBrowserTabs(status, threadId)
  if (tabs.length === 0) return null
  const active = tabs.find((tab) => tab.active) ?? tabs[0]
  const host = hostOf(active)
  const focusing = threadId !== null && focusThreadId === threadId

  const handleFocus = () => {
    if (!threadId) return
    if (focusing) {
      stopFocus()
      return
    }
    // 先打开右栏（打开动作会自己校准活动标签），再进入聚焦，避免被打开流程里的切换提前取消。
    openBrowserInAgentRail()
    setActiveTab(active.id)
    startFocus(threadId, active.id)
  }

  return (
    <div className="flex w-full min-w-0 items-center justify-between gap-3 text-[11px] text-[color:var(--color-muted-foreground)]">
      <span className="quiet-control inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1">
        <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{t('localAgent.browser.pill.summary', { count: String(tabs.length), host })}</span>
        <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.browser.pill.embedded')}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          aria-pressed={focusing}
          title={t(focusing ? 'localAgent.browser.pill.focusingHint' : 'localAgent.browser.pill.focusHint')}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors ${focusing ? 'text-[color:var(--color-primary)]' : 'hover:bg-[color:var(--color-accent)]/70 hover:text-[color:var(--color-foreground)]'}`}
          onClick={handleFocus}
        >
          {focusing ? <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-[color:var(--color-primary)]" /> : null}
          {t(focusing ? 'localAgent.browser.pill.focusing' : 'localAgent.browser.pill.focus')}
        </button>
      </span>
    </div>
  )
}
