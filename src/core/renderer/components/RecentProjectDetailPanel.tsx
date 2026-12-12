import { ArrowUpRight, Link2, Terminal } from 'lucide-react'
import { memo, useRef } from 'react'
import type { ProjectInfo } from '../../shared/types'
import { useProjectPanelContextMenu } from '../hooks/useProjectPanelContextMenu'
import { useI18n } from '../i18n'
import { useProjectDocLinks } from '../pages/detail/useProjectDocLinks'

type RecentProjectDetailPanelProps = {
  project: ProjectInfo
  /** wing：抽屉左侧信息列的资料卡（撑满剩余高度）；popover：窄窗「更多」浮层内的扁平分区。 */
  variant?: 'wing' | 'popover'
  onManageLinks: () => void
  onOpenContextMenu: (x: number, y: number) => void
}

/** 全部项目抽屉左侧信息列的资料卡：链接按列表铺开，撑满剩余高度并内部滚动。 */
export const RecentProjectDetailPanel = memo(function RecentProjectDetailPanel({ project, variant = 'wing', onManageLinks, onOpenContextMenu }: RecentProjectDetailPanelProps) {
  const { t } = useI18n()
  const { docLinks, docMenuItems } = useProjectDocLinks({ project })
  const panelRef = useRef<HTMLDivElement | null>(null)
  useProjectPanelContextMenu(panelRef, onOpenContextMenu)

  return (
    <aside ref={panelRef} className={`recent-project-wing recent-project-wing--right ${variant === 'popover' ? 'is-popover' : ''}`}>
      <section className="recent-project-wing-card recent-project-wing-card--docs">
        <div className="recent-project-detail-section-head">
          <span className="recent-project-detail-section-label">
            {t('common.docs')} <em>{docLinks.length}</em>
          </span>
          <button type="button" className="recent-project-detail-text-btn" onClick={onManageLinks}>
            {t('common.recentProjectsManage')}
          </button>
        </div>
        {docLinks.length === 0 ? (
          <div className="recent-project-detail-docs-empty">
            <Link2 className="h-3.5 w-3.5" />
            <span>{t('common.recentProjectsNoDocs')}</span>
            <button type="button" className="recent-project-detail-text-btn is-primary" onClick={onManageLinks}>
              {t('common.recentProjectsAddDoc')}
            </button>
          </div>
        ) : (
          <div className="recent-project-docs-list">
            {docMenuItems.map((item) => (
              <button key={item.linkId ?? item.url ?? item.label} type="button" className="recent-project-docs-item" title={item.description || item.label} onClick={() => void item.onOpen?.()}>
                {item.kind === 'ssh' ? <Terminal className="recent-project-docs-icon h-3 w-3" /> : <Link2 className="recent-project-docs-icon h-3 w-3" />}
                <span className="recent-project-docs-item-main">
                  <span className="recent-project-docs-name">{item.label}</span>
                  {item.description && <span className="recent-project-docs-desc">{item.description}</span>}
                </span>
                {item.tagLabel && <span className="recent-project-docs-tag">{item.tagLabel}</span>}
                <span className="recent-project-docs-go">
                  <ArrowUpRight className="h-3 w-3" />
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </aside>
  )
})
