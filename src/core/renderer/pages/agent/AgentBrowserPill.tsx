import { Globe } from 'lucide-react'
import type { LocalAgentBrowserStatus, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'
import { useI18n } from '../../i18n'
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

/** 当前会话有 Agent 标签页时显示浏览器状态与聚焦入口；关闭按钮在输入框内的浏览器入口旁。 */
export function AgentBrowserPill({ threadId, status }: AgentBrowserPillProps) {
  const { t } = useI18n()

  const tabs = selectThreadBrowserTabs(status, threadId)
  if (tabs.length === 0) return null
  const active = tabs.find((tab) => tab.active) ?? tabs[0]
  const host = hostOf(active)

  const focus = () => {
    void window.electronAPI.focusBrowserAgent()
  }

  return (
    <div className="flex w-full min-w-0 items-center justify-between gap-3 text-[11px] text-[color:var(--color-muted-foreground)]">
      <span className="quiet-control inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1">
        <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{t('localAgent.browser.pill.summary', { count: String(tabs.length), host })}</span>
        {status?.mode === 'user' ? (
          <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.browser.pill.visible')}</span>
        ) : status?.headless ? (
          <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.browser.pill.headless')}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {status?.headless ? null : (
          <button type="button" className="rounded-full px-2 py-1 transition-colors hover:bg-[color:var(--color-accent)]/70 hover:text-[color:var(--color-foreground)]" onClick={focus}>
            {t('localAgent.browser.pill.focus')}
          </button>
        )}
      </span>
    </div>
  )
}
