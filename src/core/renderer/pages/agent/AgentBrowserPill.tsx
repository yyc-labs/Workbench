import { Globe, Loader2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LocalAgentBrowserStatus, LocalAgentBrowserTabInfo } from '../../../shared/browserAgent/types'
import { useI18n } from '../../i18n'

function hostOf(tab: LocalAgentBrowserTabInfo): string {
  try {
    return new URL(tab.url).host || tab.url
  } catch {
    return tab.url
  }
}

/** 当前会话有 Agent 标签页时，在输入框上方显示浏览器状态与快捷动作。 */
export function AgentBrowserPill({ threadId }: { threadId: string | null }) {
  const { t } = useI18n()
  const [status, setStatus] = useState<LocalAgentBrowserStatus | null>(null)
  const [closing, setClosing] = useState(false)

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

  const tabs = threadId ? (status?.tabs.filter((tab) => tab.threadId === threadId) ?? []) : []
  if (!threadId || tabs.length === 0) return null
  const active = tabs.find((tab) => tab.active) ?? tabs[0]
  const host = hostOf(active)

  const focus = () => {
    void window.electronAPI.focusBrowserAgent()
  }

  const close = () => {
    if (closing) return
    setClosing(true)
    void window.electronAPI.closeBrowserAgent().finally(() => setClosing(false))
  }

  return (
    <div className="mx-auto mb-2 flex w-full max-w-[840px] items-center justify-between gap-3 text-[11px] text-[color:var(--color-muted-foreground)]">
      <span className="quiet-control inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1">
        <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{t('localAgent.browser.pill.summary', { count: String(tabs.length), host })}</span>
        {status?.mode === 'user' ? (
          <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.browser.pill.visible')}</span>
        ) : status?.headless ? (
          <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.browser.pill.headless')}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1 pr-1">
        {status?.headless ? null : (
          <button type="button" className="rounded-full px-2 py-1 transition-colors hover:bg-[color:var(--color-accent)]/70 hover:text-[color:var(--color-foreground)]" onClick={focus}>
            {t('localAgent.browser.pill.focus')}
          </button>
        )}
        <button type="button" className="inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[color:var(--color-accent)]/70 hover:text-[color:var(--color-foreground)]" onClick={close} disabled={closing}>
          {closing ? <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.8} /> : <X className="h-3 w-3" strokeWidth={1.8} />}
          {t('localAgent.browser.pill.close')}
        </button>
      </span>
    </div>
  )
}
