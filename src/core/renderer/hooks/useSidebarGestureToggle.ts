import { useEffect, useRef } from 'react'

export type SidebarGestureSide = 'left' | 'right'

export type SidebarGestureToggle = {
  /** 注册项标识：同一栏位重挂时用它区分，排查时也能看出是谁。 */
  id: string
  side: SidebarGestureSide
  toggle: () => void
  /** 切换前收尾（如关掉页面自己的右键卡片）。 */
  beforeToggle?: () => void
}

export type SidebarGestureAvailability = {
  left: boolean
  right: boolean
}

/**
 * Ctrl/Cmd + 右键手势的落点注册表：侧栏挂载时登记自己的折叠切换动作，
 * 全局手势宿主按滑动方向找到对应一侧的侧栏并触发，页面不必再各自接线。
 */
const entries = new Set<SidebarGestureToggle>()
const listeners = new Set<() => void>()
let availability: SidebarGestureAvailability = { left: false, right: false }

function hasSide(side: SidebarGestureSide): boolean {
  for (const entry of entries) {
    if (entry.side === side) return true
  }
  return false
}

function publish() {
  const next: SidebarGestureAvailability = { left: hasSide('left'), right: hasSide('right') }
  if (next.left === availability.left && next.right === availability.right) return
  availability = next
  for (const listener of listeners) listener()
}

export function registerSidebarGestureToggle(entry: SidebarGestureToggle): () => void {
  entries.add(entry)
  publish()
  return () => {
    entries.delete(entry)
    publish()
  }
}

export function subscribeSidebarGestureRegistry(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** useSyncExternalStore 的快照：只有可用性真的变了才换对象，避免手势宿主无谓重渲染。 */
export function getSidebarGestureAvailability(): SidebarGestureAvailability {
  return availability
}

/** 触发某一侧当前挂载的全部侧栏；该侧没有任何侧栏时返回 false。 */
export function toggleSidebarsByGesture(side: SidebarGestureSide): boolean {
  const targets = Array.from(entries).filter((entry) => entry.side === side)
  if (targets.length === 0) return false
  for (const entry of targets) entry.beforeToggle?.()
  for (const entry of targets) entry.toggle()
  return true
}

export function useSidebarGestureToggle({ id, side, enabled = true, toggle, beforeToggle }: SidebarGestureToggle & { enabled?: boolean }): void {
  const latestRef = useRef({ toggle, beforeToggle })

  useEffect(() => {
    latestRef.current = { toggle, beforeToggle }
  }, [toggle, beforeToggle])

  useEffect(() => {
    if (!enabled) return
    return registerSidebarGestureToggle({
      id,
      side,
      toggle: () => latestRef.current.toggle(),
      beforeToggle: () => latestRef.current.beforeToggle?.(),
    })
  }, [enabled, id, side])
}
