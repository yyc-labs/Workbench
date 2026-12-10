import { Globe } from 'lucide-react'
import { BrowserPanel } from '../../components/browser-panel/BrowserPanel'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'

/**
 * Agent 页右 rail 的「浏览器」tab：浏览器本体直接内嵌在这里。
 *
 * 与主窗口的 Ctrl+B 面板共用同一批原生 WebContentsView 与 store，但 Agent 页没有
 * 悬浮/收起整个面板的概念——打开浏览器 tab 就是打开浏览器，切走 tab 即离开；
 * 想要整屏看网页时用面板头部的全屏两档（F11 带头部 / Shift+F11 只看网页）。
 * 标签条按「用户 / 各项目」分组呈现，点击分组药丸就地展开/收起该组标签页。
 */
export function AgentBrowserRail({ projectId, threadId }: { projectId: string; threadId?: string | null }) {
  const { t } = useI18n()
  // 顶层卡片窗打开时页面归它：rail 必须整体下架，否则两个宿主会同时出版可见矩形，
  // 主进程只能把同一份 WebContentsView 在两个窗口之间来回搬（表现为页面反复跳槽）。
  const cardOpen = useAppStore((s) => s.browserPanelCardOpen)

  if (cardOpen) {
    return (
      <div className="flex h-full min-h-0 w-full pl-1">
        <div className="browser-panel-empty">
          <Globe className="h-5 w-5" aria-hidden="true" />
          <p className="browser-panel-empty-title">{t('localAgent.browser.cardOwned.title')}</p>
          <p className="browser-panel-empty-hint">{t('localAgent.browser.cardOwned.hint')}</p>
          <button
            type="button"
            className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
            onClick={() => {
              // 用户主动取回：收起顶层卡片，rail 恢复可见后自动接管视图。
              void window.electronAPI.closeBrowserPanelCard({ restoreVisible: false }).catch(() => undefined)
            }}
          >
            {t('localAgent.browser.cardOwned.takeBack')}
          </button>
        </div>
      </div>
    )
  }

  // 左缘让 4px：浏览器原生视图不再贴着 rail 分隔线，悬浮/拖宽时那条高亮线有呼吸空间。
  return (
    <div className="flex h-full min-h-0 w-full pl-1">
      <BrowserPanel embedded projectId={projectId} agentThreadId={threadId ?? null} />
    </div>
  )
}
