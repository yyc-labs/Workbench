import { useSyncExternalStore } from 'react'
import { getSidebarGestureAvailability, subscribeSidebarGestureRegistry, toggleSidebarsByGesture } from '../hooks/useSidebarGestureToggle'
import { SidebarGestureHost } from './SidebarGestureHost'

/**
 * 全局 Ctrl/Cmd + 右键手势宿主：左右滑折叠/展开当前页面登记的那一侧侧栏，下滑折叠/展开项目页头部。
 * 侧栏通过 useProjectSidebar（或 useSidebarGestureToggle）自动登记，页面无需再各自挂手势。
 */
export function GlobalSidebarGestureHost() {
  const availability = useSyncExternalStore(subscribeSidebarGestureRegistry, getSidebarGestureAvailability)

  return (
    <SidebarGestureHost
      onToggleLeftSidebar={availability.left ? () => toggleSidebarsByGesture('left') : undefined}
      onToggleRightSidebar={availability.right ? () => toggleSidebarsByGesture('right') : undefined}
      onToggleHeader={() => {
        window.dispatchEvent(new CustomEvent('app:toggle-project-header'))
      }}
    />
  )
}
