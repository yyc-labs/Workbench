import { Suspense } from 'react'
import { Route, MemoryRouter as Router, Routes } from 'react-router-dom'
import { AppGlobalEffects } from './app/AppGlobalEffects'
import { AppHeaderSlotsProvider } from './app/AppHeaderSlots'
import { AppWindowTitleBar, WindowTitleSync } from './app/AppWindowTitleBar'
import { APP_ROUTES } from './app/appRoutes'
import { BrowserPanelLayer } from './components/browser-panel/BrowserPanelLayer'
import { TerminalCollectionLayer } from './components/terminal-collection/TerminalCollectionLayer'
import { useI18n } from './i18n'

function AppRouteFallback() {
  const { t } = useI18n()
  return <div className="flex h-full min-h-0 items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
}

export function App() {
  return (
    <Router>
      <AppHeaderSlotsProvider>
        <WindowTitleSync />
        <AppGlobalEffects />
        <div className="app-shell">
          <AppWindowTitleBar />
          <div className="app-content">
            <Suspense fallback={<AppRouteFallback />}>
              <Routes>
                {APP_ROUTES.map((route) => (
                  <Route key={route.id} path={route.path} element={route.element} />
                ))}
              </Routes>
            </Suspense>
          </div>
        </div>
      </AppHeaderSlotsProvider>
      <TerminalCollectionLayer />
      <BrowserPanelLayer />
    </Router>
  )
}
