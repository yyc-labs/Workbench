import { type ReactNode } from 'react'
import { AppHeaderSlotTarget } from '../app/AppHeaderSlots'
import { useI18n } from '../i18n'
import { AppRouteHeader } from './AppRouteHeader'
import { type ProjectPanePreload, type ProjectPaneTab, ProjectPaneTabs } from './ProjectPaneTabs'

type ProjectRouteHeaderProps = {
  title: string
  /** 标题悬浮提示：项目绝对路径。 */
  titleTooltip?: string
  /** Badge rendered as a sibling of the title (e.g. run status). */
  titleBadge?: ReactNode
  onBack: () => void
  backLabel?: string
  activePane: ProjectPaneTab
  onPreloadPane?: ProjectPanePreload
  onSelectPane: (pane: ProjectPaneTab) => void
  /** Page-specific actions rendered into the drop-down card. */
  actions?: ReactNode
}

/**
 * Project sub-route identity rendered into the app window chrome. Pane
 * navigation and page actions live in the shared app-route drop-down card.
 */
export function ProjectRouteHeader({ title, titleTooltip, titleBadge, onBack, backLabel, activePane, onPreloadPane, onSelectPane, actions }: ProjectRouteHeaderProps) {
  const { t } = useI18n()

  return (
    <AppRouteHeader
      title={title}
      titleTooltip={titleTooltip}
      titleBadge={titleBadge}
      onBack={onBack}
      backLabel={backLabel}
      cardLabel={t('common.projectActions')}
      renderCard={(close) => ({
        start: <AppHeaderSlotTarget slot="start" className="app-route-card__slot-start" />,
        center: (
          <ProjectPaneTabs
            activePane={activePane}
            onPreloadPane={onPreloadPane}
            onSelectPane={(pane) => {
              close()
              onSelectPane(pane)
            }}
          />
        ),
        end: (
          <>
            {actions}
            <AppHeaderSlotTarget slot="actions" className="app-route-card__slot-actions" />
          </>
        ),
      })}
    />
  )
}
