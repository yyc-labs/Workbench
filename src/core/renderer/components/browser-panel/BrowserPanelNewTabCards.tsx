import { Globe, Plus, Star, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { browserUrlHost } from '../../lib/browserPanelModel'
import { BROWSER_PANEL_FAVORITES_LIMIT, normalizeBrowserFavoriteUrl } from '../../lib/browserPanelStorage'
import { browserFaviconOrigin, useBrowserPanelFavicons } from './useBrowserPanelFavicons'

const NEW_TAB_CARD_LIMIT = 8

export interface BrowserPanelNewTabTabOption {
  url: string
  title: string
}

function hostInitial(url: string): string {
  const host = browserUrlHost(url).replace(/^www\./, '')
  return (host[0] ?? '?').toUpperCase()
}

function hostLabel(url: string): string {
  return browserUrlHost(url).replace(/^www\./, '')
}

/**
 * 新建标签页的卡片网格：常用站点置顶（可从已有标签选或手写），下面是最近访问。
 * 每张卡片显示站点 favicon（主进程按 origin 获取并缓存，失败回落首字母）。
 */
export function BrowserPanelNewTabCards({
  entries,
  favorites,
  openTabs,
  onOpen,
  onRemove,
  onAddFavorite,
  onRemoveFavorite,
}: {
  entries: readonly string[]
  favorites: readonly string[]
  openTabs: readonly BrowserPanelNewTabTabOption[]
  onOpen: (url: string) => void
  onRemove: (url: string) => void
  onAddFavorite: (url: string) => boolean
  onRemoveFavorite: (url: string) => void
}) {
  const { t } = useI18n()
  const recent = useMemo(() => entries.slice(0, NEW_TAB_CARD_LIMIT).filter((entry) => !favorites.includes(entry)), [entries, favorites])
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState(false)
  const iconUrls = useMemo(() => [...favorites, ...recent, ...openTabs.map((tab) => tab.url)], [favorites, recent, openTabs])
  const icons = useBrowserPanelFavicons(iconUrls)
  const pickableTabs = useMemo(() => {
    const seen = new Set(favorites)
    return openTabs.filter((tab) => {
      const url = normalizeBrowserFavoriteUrl(tab.url)
      if (!url || seen.has(url)) return false
      seen.add(url)
      return true
    })
  }, [favorites, openTabs])

  const submitDraft = () => {
    const url = normalizeBrowserFavoriteUrl(draft)
    if (!url || !onAddFavorite(url)) {
      setError(true)
      return
    }
    setDraft('')
    setError(false)
    setAdding(false)
  }

  const renderCard = (url: string, favorite: boolean) => {
    const host = hostLabel(url)
    const icon = icons[browserFaviconOrigin(url) ?? '']
    const removeLabel = t(favorite ? 'codeWorkspace.browserPanelFavoriteRemove' : 'codeWorkspace.browserPanelRemoveHistory')
    return (
      <div key={url} className="browser-panel-new-tab-card-wrap">
        <button type="button" className="browser-panel-new-tab-card" onClick={() => onOpen(url)} title={url} data-no-drag="true">
          <span className="browser-panel-new-tab-icon" aria-hidden="true">
            {icon ? <img src={icon} alt="" className="browser-panel-new-tab-favicon" draggable={false} /> : hostInitial(url)}
          </span>
          <span className="browser-panel-new-tab-label">{host}</span>
          {favorite ? <Star className="browser-panel-new-tab-star" aria-hidden="true" /> : null}
        </button>
        <button type="button" className="browser-panel-new-tab-remove" onClick={() => (favorite ? onRemoveFavorite(url) : onRemove(url))} title={removeLabel} aria-label={removeLabel} data-no-drag="true">
          <X className="h-3 w-3" />
        </button>
      </div>
    )
  }

  return (
    <div className="browser-panel-new-tab-cards">
      {favorites.length > 0 || adding ? (
        <section className="browser-panel-new-tab-section">
          <div className="browser-panel-new-tab-section-head">
            <span className="browser-panel-new-tab-section-title">{t('codeWorkspace.browserPanelFavorites')}</span>
            <span className="browser-panel-new-tab-section-meta">
              {favorites.length}/{BROWSER_PANEL_FAVORITES_LIMIT}
            </span>
          </div>
          <div className="browser-panel-new-tab-grid">
            {favorites.map((url) => renderCard(url, true))}
            {!adding ? (
              <button
                type="button"
                className="browser-panel-new-tab-add-card"
                onClick={() => {
                  setAdding(true)
                  setError(false)
                }}
                title={t('codeWorkspace.browserPanelAddFavorite')}
                data-no-drag="true"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t('codeWorkspace.browserPanelAddFavorite')}</span>
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {adding ? (
        <div className="browser-panel-new-tab-form" data-no-drag="true">
          <div className="browser-panel-new-tab-form-row">
            <input
              className="browser-panel-new-tab-input"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setError(false)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submitDraft()
                else if (event.key === 'Escape') setAdding(false)
              }}
              placeholder={t('codeWorkspace.browserPanelFavoritePlaceholder')}
              aria-label={t('codeWorkspace.browserPanelFavoritePlaceholder')}
              autoFocus
            />
            <button type="button" className="browser-panel-new-tab-action" onClick={submitDraft}>
              {t('codeWorkspace.browserPanelFavoriteAdd')}
            </button>
            <button type="button" className="browser-panel-new-tab-action is-quiet" onClick={() => setAdding(false)}>
              {t('codeWorkspace.browserPanelFavoriteDone')}
            </button>
          </div>
          <p className="browser-panel-new-tab-form-tip">{error ? t('codeWorkspace.browserPanelFavoriteFailed') : t('codeWorkspace.browserPanelFavoriteTip')}</p>
          {pickableTabs.length > 0 ? (
            <div className="browser-panel-new-tab-picks">
              <span className="browser-panel-new-tab-section-title">{t('codeWorkspace.browserPanelFavoriteFromTabs')}</span>
              <div className="browser-panel-new-tab-pick-list">
                {pickableTabs.map((tab) => {
                  const url = normalizeBrowserFavoriteUrl(tab.url) ?? tab.url
                  const icon = icons[browserFaviconOrigin(url) ?? '']
                  return (
                    <button key={url} type="button" className="browser-panel-new-tab-pick" onClick={() => setError(!onAddFavorite(url))} title={url}>
                      {icon ? <img src={icon} alt="" className="browser-panel-new-tab-favicon" draggable={false} /> : <Globe className="h-3 w-3 shrink-0 opacity-70" />}
                      <span className="browser-panel-new-tab-pick-label">{tab.title || hostLabel(url)}</span>
                      <span className="browser-panel-new-tab-pick-host">{hostLabel(url)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {recent.length > 0 ? (
        <section className="browser-panel-new-tab-section">
          <div className="browser-panel-new-tab-section-head">
            <span className="browser-panel-new-tab-section-title">{t('codeWorkspace.browserPanelRecent')}</span>
          </div>
          <div className="browser-panel-new-tab-grid">{recent.map((url) => renderCard(url, false))}</div>
        </section>
      ) : null}

      {favorites.length === 0 && !adding && recent.length === 0 ? (
        <p className="browser-panel-new-tab-hint">
          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
          {t('codeWorkspace.browserPanelEmptyHint')}
        </p>
      ) : null}
      {favorites.length === 0 && !adding && recent.length > 0 ? (
        <button type="button" className="browser-panel-new-tab-add-inline" onClick={() => setAdding(true)} data-no-drag="true">
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {t('codeWorkspace.browserPanelAddFavorite')}
        </button>
      ) : null}
    </div>
  )
}
