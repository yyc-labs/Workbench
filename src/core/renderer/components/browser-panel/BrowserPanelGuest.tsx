import { CircleAlert, RotateCw } from 'lucide-react'
import type { BrowserPanelViewState } from '../../../shared/browserPanel/types'
import { useI18n } from '../../i18n'

/**
 * 内置浏览器面板的单个标签占位。
 *
 * 真正的页面是主进程里的 WebContentsView，盖在宿主 DOM 之上；这里只保留一个
 * 同尺寸占位 div（背景/圆角由 CSS 负责），由 BrowserPanel 测量它的视口矩形并
 * 每秒帧最多一次出版给主进程 setBounds。错误/崩溃时主进程隐藏视图，这里的错误卡
 * 才可见；加载中改用工具栏细指示（视图盖住 DOM，居中遮罩会被挡住）。
 */

export interface BrowserPanelGuestProps {
  tabId: string
  active: boolean
  viewState?: BrowserPanelViewState
  onRetry: (tabId: string) => void
}

export function BrowserPanelGuest({ tabId, active, viewState, onRetry }: BrowserPanelGuestProps) {
  const { t } = useI18n()
  const status = viewState?.status
  const failed = active && (status === 'error' || status === 'crashed')

  return (
    <div className={`browser-panel-guest${active ? ' is-active' : ' is-inactive'}`} aria-hidden={!active}>
      <div className="browser-panel-guest-host" data-browser-tab-id={tabId} />
      {failed ? (
        <div className="browser-panel-guest-overlay is-error">
          <CircleAlert className="h-5 w-5" aria-hidden="true" />
          <p className="browser-panel-guest-error-title">{t(status === 'crashed' ? 'codeWorkspace.browserPanelPageCrashed' : 'codeWorkspace.browserPanelLoadFailed')}</p>
          <p className="browser-panel-guest-error-hint">{t('codeWorkspace.browserPanelLoadFailedHint')}</p>
          <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onRetry(tabId)}>
            <RotateCw className="h-3.5 w-3.5" />
            {t('codeWorkspace.browserPanelRetry')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
