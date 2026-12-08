import { useEffect, useState } from 'react'
import { type BrowserPanelGeometry, type BrowserPanelMode, type BrowserPanelRect, type BrowserPanelViewport, anchorBrowserPanelFloatRect, clampBrowserPanelFloatRect } from '../../lib/browserPanelModel'
import { readBrowserPanelViewport } from '../../lib/browserPanelViewport'
import { useAppStore } from '../../stores/appStore'

/**
 * 面板几何（形态 / 停靠宽度 / 悬浮宽高与位置）。
 *
 * 数据与持久化都在 store（`appStore.browserPanelSlice`）：面板是 App 壳层的全局一层，
 * 几何全局一份、落 localStorage。窗口尺寸变化**不改写**记忆布局：本 hook 只把
 * 「用户摆放时的视口 → 当前视口」按最近边换算成实际渲染矩形，并临时钳回可视区，
 * 窗口恢复原尺寸后悬浮面板回到原来的位置和大小。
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
  const [viewport, setViewport] = useState(readViewport)

  useEffect(() => {
    const onResize = () => setViewport(readViewport())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 渲染矩形 = 记忆矩形按最近边搬到当前视口，再钳回可视区；store 里的原值不动，
  // 所以窗口缩小造成的临时收拢不会覆盖用户布局（恢复窗口尺寸后自动回到原位）。
  // docked 记忆也要算：页面没有槽位时会按悬浮渲染。
  const floatRect = clampBrowserPanelFloatRect(anchorBrowserPanelFloatRect(geometry.floatRect, geometry.floatViewport, viewport), viewport)

  return { geometry: { ...geometry, floatRect }, setMode, setDockWidth, setFloatRect }
}
