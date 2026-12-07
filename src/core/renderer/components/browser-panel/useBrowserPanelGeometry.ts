import { useEffect } from 'react'
import { type BrowserPanelGeometry, type BrowserPanelMode, type BrowserPanelRect, type BrowserPanelViewport, clampBrowserPanelFloatRect } from '../../lib/browserPanelModel'
import { readBrowserPanelViewport } from '../../lib/browserPanelViewport'
import { useAppStore } from '../../stores/appStore'

/**
 * 面板几何（形态 / 停靠宽度 / 悬浮宽高与位置）。
 *
 * 数据与持久化都在 store（`appStore.browserPanelSlice`）：面板是 App 壳层的全局一层，
 * 几何全局一份、落 localStorage；本 hook 只负责「窗口缩放时把悬浮矩形钳制回视口」。
 */

function readViewport(): BrowserPanelViewport {
  return readBrowserPanelViewport()
}

export interface BrowserPanelGeometryController {
  geometry: BrowserPanelGeometry
  setMode: (mode: BrowserPanelMode) => void
  setDockWidth: (width: number) => void
  setFloatRect: (rect: BrowserPanelRect) => void
}

export function useBrowserPanelGeometry(): BrowserPanelGeometryController {
  const geometry = useAppStore((s) => s.browserPanelGeometry)
  const setMode = useAppStore((s) => s.setBrowserPanelMode)
  const setDockWidth = useAppStore((s) => s.setBrowserPanelDockWidth)
  const setFloatRect = useAppStore((s) => s.setBrowserPanelFloatRect)

  // 窗口尺寸变化：悬浮矩形重新钳制回视口，避免面板留在屏幕外找不回来。
  useEffect(() => {
    const onResize = () => {
      const state = useAppStore.getState()
      if (state.browserPanelGeometry.mode !== 'floating') return
      setFloatRect(clampBrowserPanelFloatRect(state.browserPanelGeometry.floatRect, readViewport()))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [setFloatRect])

  return { geometry, setMode, setDockWidth, setFloatRect }
}
