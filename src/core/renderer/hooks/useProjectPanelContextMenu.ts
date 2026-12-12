import { type RefObject, useEffect } from 'react'

/** 整个面板表面右键打开项目菜单；带 data-project-menu-skip 的子入口保留自己的右键语义。 */
export function useProjectPanelContextMenu(panelRef: RefObject<HTMLElement | null>, onOpenContextMenu: (x: number, y: number) => void) {
  useEffect(() => {
    const element = panelRef.current
    if (!element) return
    const handleContextMenu = (event: MouseEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-project-menu-skip]')) return
      event.preventDefault()
      onOpenContextMenu(event.clientX, event.clientY)
    }
    element.addEventListener('contextmenu', handleContextMenu)
    return () => element.removeEventListener('contextmenu', handleContextMenu)
  }, [panelRef, onOpenContextMenu])
}
