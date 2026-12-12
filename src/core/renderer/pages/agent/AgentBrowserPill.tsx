import { Globe } from 'lucide-react'
import type { LocalAgentBrowserStatus, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'
import { BROWSER_PANEL_HEADER_HEIGHT } from '../../../shared/browserPanel/geometry'
import { selectThreadBrowserTabs } from '../../hooks/useAgentBrowserStatus'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'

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
  const openAgentTabInBrowserCard = useAppStore((s) => s.openAgentTabInBrowserCard)

  const tabs = selectThreadBrowserTabs(status, threadId)
  if (tabs.length === 0) return null
  const active = tabs.find((tab) => tab.active) ?? tabs[0]
  const host = hostOf(active)

  // 聚焦 = 在独立浏览器窗里按 Agent 视口 1:1 查看当前标签（非置顶）；运行中打开的窗口跑完会自动取回。
  // 应用内 rail 在运行中不展示 Agent 标签（会挤压 Agent 版面），只留提示。
  const handleFocus = () => {
    if (!threadId) return
    openAgentTabInBrowserCard(active.id, { chromeHeight: BROWSER_PANEL_HEADER_HEIGHT })
  }

  return (
    <div className="flex w-full min-w-0 items-center justify-between gap-3 text-[11px] text-[color:var(--color-muted-foreground)]">
      <span className="quiet-control inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1">
        <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{t('localAgent.browser.pill.summary', { count: String(tabs.length), host })}</span>
        <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.browser.pill.embedded')}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <button type="button" title={t('localAgent.browser.pill.focusHint')} className="inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[color:var(--color-accent)]/70 hover:text-[color:var(--color-foreground)]" onClick={handleFocus}>
          {t('localAgent.browser.pill.focus')}
        </button>
      </span>
    </div>
  )
}
