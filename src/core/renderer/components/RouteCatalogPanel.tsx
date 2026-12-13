import { ArrowUpRight } from 'lucide-react'
import { memo, useCallback, useMemo } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { buildRouteCatalogEntries, ROUTE_CATALOG_ICON_MAP, type RouteCatalogEntry } from '../app/appRoutes'
import { useI18n } from '../i18n'
import { BIG_ROUTE_IDS } from '../lib/bigRoutes'

type RouteCatalogPanelProps = {
  onClose: () => void
}

/** 抽屉右栏下方常驻的 5 个顶层大路由；条目从路由注册表过滤，不另维护路径。 */
export const RouteCatalogPanel = memo(function RouteCatalogPanel({ onClose }: RouteCatalogPanelProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const currentPath = location.pathname

  const entries = useMemo(() => {
    const byId = new Map(buildRouteCatalogEntries({ t, projectTargetLabel: '' }).map((entry) => [entry.id, entry]))
    return BIG_ROUTE_IDS.map((id) => byId.get(id))
      .filter((entry): entry is RouteCatalogEntry => Boolean(entry))
      .map((entry) => (entry.id === 'settings-default' ? { ...entry, label: t('common.settings') } : entry))
  }, [t])

  const handleOpenEntry = useCallback(
    (entry: RouteCatalogEntry) => {
      if (!entry.targetPath) return
      onClose()
      navigate(entry.targetPath)
    },
    [navigate, onClose],
  )

  return (
    <aside className="recent-project-catalog" aria-label={t('common.routeCatalog.title')}>
      <div className="recent-project-catalog-head">
        <span className="recent-project-catalog-title">{t('common.routeCatalog.title')}</span>
        <span className="recent-project-catalog-count-badge">{entries.length}</span>
      </div>

      <div className="recent-project-catalog-list">
        {entries.map((entry) => {
          const Icon = ROUTE_CATALOG_ICON_MAP[entry.icon]
          const isCurrent = entry.id === 'settings-default' ? currentPath.startsWith('/settings') : entry.targetPath === currentPath

          return (
            <button key={entry.id} type="button" className={`recent-project-catalog-row${isCurrent ? ' is-current' : ''}`} title={entry.description} aria-current={isCurrent ? 'page' : undefined} onClick={() => handleOpenEntry(entry)}>
              <span className="recent-project-catalog-tile">
                <Icon className="h-4 w-4" strokeWidth={1.8} />
              </span>
              <span className="recent-project-catalog-main">
                <span className="recent-project-catalog-name">
                  <span className="recent-project-catalog-name-text">{entry.label}</span>
                  {isCurrent && <span className="recent-project-catalog-current">{t('common.routeCatalog.currentBadge')}</span>}
                </span>
                <span className="recent-project-catalog-sub">{entry.description}</span>
              </span>
              {!isCurrent && <ArrowUpRight className="recent-project-catalog-go h-3.5 w-3.5" strokeWidth={1.8} />}
            </button>
          )
        })}
      </div>
    </aside>
  )
})
