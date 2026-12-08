import type { BrowserPageExecutionState, LocalAgentBrowserTabHealth } from '../../../shared/browserAgent/types'

export interface ViewHealthInput {
  view: Electron.WebContentsView
  webContents: Electron.WebContents
  hostAvailable: boolean
  hostMode: 'offscreen' | 'hidden'
  pageExecutionState: BrowserPageExecutionState
  throttlingEnabled: boolean
}

function pageProbe(webContents: Electron.WebContents): Promise<{ width: number; height: number; visibility: 'visible' | 'hidden' | 'prerender' } | null> {
  return Promise.race([
    webContents
      .executeJavaScript('({ width: window.innerWidth, height: window.innerHeight, visibility: document.visibilityState })')
      .then((value: { width: number; height: number; visibility: 'visible' | 'hidden' | 'prerender' }) => value)
      .catch(() => null),
    new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 1_500)
      timer.unref?.()
    }),
  ])
}

export async function measureViewHealth(input: ViewHealthInput): Promise<LocalAgentBrowserTabHealth> {
  const bounds = input.view.getBounds()
  const probe = input.webContents.isDestroyed() ? null : await pageProbe(input.webContents)
  return {
    viewportWidth: probe?.width ?? bounds.width,
    viewportHeight: probe?.height ?? bounds.height,
    documentVisibility: probe?.visibility ?? 'hidden',
    pageClosed: input.webContents.isDestroyed(),
    hostAvailable: input.hostAvailable,
    hostMode: input.hostMode,
    throttlingEnabled: input.throttlingEnabled,
    pageExecutionState: input.pageExecutionState,
  }
}

export function isZeroViewport(health: Pick<LocalAgentBrowserTabHealth, 'viewportWidth' | 'viewportHeight'>): boolean {
  return health.viewportWidth <= 0 || health.viewportHeight <= 0
}
