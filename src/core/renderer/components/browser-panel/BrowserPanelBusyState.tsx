import { Globe, MoveUpRight } from 'lucide-react'
import { useI18n } from '../../i18n'

/**
 * 「AI 正在使用该标签」占位：运行中的 Agent 页面不在应用内面板/rail 展示，
 * 避免用户窗口尺寸把 Agent 的版面挤变形；想看就去独立浏览器窗（按视口 1:1）。
 *
 * 注意不能带 `browser-panel-guest is-active`：矩形出版靠这个类名找活动访客，
 * 带上它主进程会把原生视图盖到这张提示卡上。
 */
export function BrowserPanelBusyState({ viewport, onOpenExternal }: { viewport?: { width: number; height: number } | null; onOpenExternal: () => void }) {
  const { t } = useI18n()
  return (
    <div className="browser-panel-guest">
      <div className="browser-panel-empty">
        <Globe className="h-5 w-5" aria-hidden="true" />
        <p className="browser-panel-empty-title">{t('localAgent.browser.busy.title')}</p>
        <p className="browser-panel-empty-hint">{viewport ? t('localAgent.browser.busy.hintWithViewport', { viewport: `${viewport.width}×${viewport.height}` }) : t('localAgent.browser.busy.hint')}</p>
        <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onOpenExternal}>
          <MoveUpRight className="h-3.5 w-3.5" />
          {t('localAgent.browser.busy.openExternal')}
        </button>
      </div>
    </div>
  )
}
