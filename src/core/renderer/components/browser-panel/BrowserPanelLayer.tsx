import { useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { getProjectIdFromPath } from '../../lib/routeProjectContext'
import { useAppStore } from '../../stores/appStore'
import { BrowserPanel } from './BrowserPanel'
import { useBrowserPanelGeometry } from './useBrowserPanelGeometry'

/**
 * 内置浏览器面板层（Ctrl+B）：挂在 App 壳层（Router 内、Routes 外），任何页面都能开合。
 *
 * - 面板只有一份、常驻挂载：跨页面切换时 webview 不会被卸载重载；
 * - Code 页、文件预览页与转录页会注册「第三列槽位」（`browserPanelDockRect` + `browserPanelCanDock`）：
 *   槽位在，才允许停靠；离开这些页面自动退回悬浮形态，但标签和页面状态都保留；
 * - 几何按路由项目记忆（非项目路由沿用当前几何）。
 */

export function BrowserPanelLayer() {
  const location = useLocation()
  const projectId = useMemo(() => getProjectIdFromPath(location.pathname) ?? '', [location.pathname])
  const { geometry, setMode, setDockWidth, setFloatRect } = useBrowserPanelGeometry()
  const visible = useAppStore((s) => s.browserPanelVisible)
  const setVisible = useAppStore((s) => s.setBrowserPanelVisible)
  const dockRect = useAppStore((s) => s.browserPanelDockRect)
  const canDock = useAppStore((s) => s.browserPanelCanDock)
  const dockFlush = useAppStore((s) => s.browserPanelDockFlush)
  const railDockAvailable = useAppStore((s) => s.browserPanelRailDockAvailable)
  // 首次打开前不挂载：避免一启动就把上次的标签页在后台加载一遍。
  // 之后即使收起也保持挂载（只隐藏），再打开不重新加载页面。
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    if (visible) setMounted(true)
  }, [visible])

  if (!mounted) return null

  const mode = geometry.mode === 'docked' && canDock && dockRect ? 'docked' : 'floating'
  // Agent 页的浏览器由右栏内嵌承载：该页的全局悬浮面板一律压制（保留挂载/标签状态），
  // 离开 Agent 页后按原有 visible 恢复。
  const effectiveVisible = visible && !railDockAvailable

  return (
    <BrowserPanel projectId={projectId} visible={effectiveVisible} mode={mode} dockWidth={geometry.dockWidth} floatRect={geometry.floatRect} dockRect={dockRect} canDock={canDock} dockFlush={dockFlush} onSetMode={setMode} onSetDockWidth={setDockWidth} onSetFloatRect={setFloatRect} onClose={() => setVisible(false)} />
  )
}
