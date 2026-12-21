import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { endProjectPathDrag, isProjectPathDragActive, PROJECT_PATH_DRAG_MIME, readProjectPathDragLine, readProjectPathsFromDataTransfer } from './code.treeDrag'
import { canSplitPanelRect, type DropRectLike, resolveWorkspaceDropZone, type WorkspaceDropZone } from './code.workspaceRailModel'

export const WORKSPACE_DRAG_ACTIVATION_THRESHOLD = 5
export const WORKSPACE_DRAG_HINT_DELAY_MS = 500

export type WorkspaceDropOverlayState = {
  mode: 'panel' | 'empty' | 'workingSet'
  rect: DropRectLike
  zone: WorkspaceDropZone | null
  /** 当前目标是否允许放置（容量守卫；空态还要求指针在落点区内）。 */
  allowed: boolean
  /** 指针是否正落在有效落点区域（空态 placeholder / 面板命中）。 */
  active: boolean
  hintVisible: boolean
}

export type WorkspacePanelDropTarget = {
  panelId: string
  zone: WorkspaceDropZone | null
  rect: DropRectLike
  allowed: boolean
}

export type RailDropZone = {
  rect: DropRectLike
  allowed: boolean
  placement: 'root' | 'append'
}

export type WorkspaceExternalDropTarget = { kind: 'panel'; panelId: string; zone: WorkspaceDropZone } | { kind: 'root' } | { kind: 'append' } | { kind: 'workingSet' }

export function rectFromDomRect(rect: DOMRect | { left: number; top: number; width: number; height: number }): DropRectLike {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

/** 左侧文件树面板整体作为「保存为工作集」落点，拖拽经过时显示占位卡片。 */
export function getWorkingSetDropZoneRect(): DropRectLike | null {
  if (typeof document === 'undefined') return null
  const zone = document.querySelector<HTMLElement>('[data-working-set-drop-zone]')
  if (!zone || zone.closest('[data-workspace-hidden="true"]')) return null
  return rectFromDomRect(zone.getBoundingClientRect())
}

export function pointInRect(clientX: number, clientY: number, rect: DropRectLike): boolean {
  return clientX >= rect.left && clientX <= rect.left + rect.width && clientY >= rect.top && clientY <= rect.top + rect.height
}

/** 命中指针下方的现存工作区面板（排除源面板 / 隐藏抽屉），并计算四方向落点与容量。 */
export function computeWorkspaceDropTarget(clientX: number, clientY: number, excludePanelId?: string | null): WorkspacePanelDropTarget | null {
  if (typeof document === 'undefined') return null
  const elements = document.querySelectorAll<HTMLElement>('[data-workspace-panel-id]')
  for (const element of elements) {
    const panelId = element.dataset.workspacePanelId
    if (!panelId || panelId === excludePanelId) continue
    if (element.closest('[data-workspace-hidden="true"]')) continue
    const rect = rectFromDomRect(element.getBoundingClientRect())
    if (!pointInRect(clientX, clientY, rect)) continue
    const zone = resolveWorkspaceDropZone(clientX, clientY, rect)
    return {
      panelId,
      zone,
      rect,
      allowed: zone ? canSplitPanelRect(rect, zone) : false,
    }
  }
  return null
}

export function useWorkspacePanelPointerDrag(onMove: (sourcePanelId: string, targetPanelId: string, zone: WorkspaceDropZone) => void, onExternalDrop?: (clientX: number, clientY: number) => void) {
  const onMoveRef = useRef(onMove)
  onMoveRef.current = onMove
  const onExternalDropRef = useRef(onExternalDrop)
  onExternalDropRef.current = onExternalDrop
  const [drag, setDrag] = useState<{ sourcePanelId: string; target: WorkspacePanelDropTarget | null; workingSetRect: DropRectLike | null; hintVisible: boolean } | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      cleanupRef.current?.()
    },
    [],
  )

  const startPanelDrag = useCallback((event: ReactPointerEvent<HTMLElement>, sourcePanelId: string) => {
    if (event.button !== 0 || cleanupRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startY = event.clientY
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    let active = false
    let target: WorkspacePanelDropTarget | null = null
    let workingSetActive = false
    let hintTimer = 0
    let lastX = startX
    let lastY = startY

    const finish = (cancelled: boolean, dropX = lastX, dropY = lastY) => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleCancel)
      window.removeEventListener('blur', handleCancel)
      window.removeEventListener('keydown', handleKey)
      window.clearTimeout(hintTimer)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      cleanupRef.current = null
      setDrag(null)
      if (cancelled || !active) return
      if (workingSetActive && onExternalDropRef.current) {
        onExternalDropRef.current(dropX, dropY)
        return
      }
      if (target?.zone && target.allowed) {
        onMoveRef.current(sourcePanelId, target.panelId, target.zone)
      }
    }

    const handleMove = (moveEvent: PointerEvent) => {
      if (!active) {
        if (Math.max(Math.abs(moveEvent.clientX - startX), Math.abs(moveEvent.clientY - startY)) <= WORKSPACE_DRAG_ACTIVATION_THRESHOLD) return
        active = true
        document.body.style.cursor = 'grabbing'
        document.body.style.userSelect = 'none'
        setDrag({ sourcePanelId, target: null, workingSetRect: null, hintVisible: false })
        hintTimer = window.setTimeout(() => {
          setDrag((previous) => (previous && previous.sourcePanelId === sourcePanelId ? { ...previous, hintVisible: true } : previous))
        }, WORKSPACE_DRAG_HINT_DELAY_MS)
      }
      lastX = moveEvent.clientX
      lastY = moveEvent.clientY
      const workingSetRect = getWorkingSetDropZoneRect()
      const nextWorkingSetActive = Boolean(workingSetRect && pointInRect(moveEvent.clientX, moveEvent.clientY, workingSetRect))
      workingSetActive = nextWorkingSetActive
      const nextTarget = nextWorkingSetActive ? null : computeWorkspaceDropTarget(moveEvent.clientX, moveEvent.clientY, sourcePanelId)
      target = nextTarget
      setDrag((previous) => (previous ? { ...previous, target: nextTarget, workingSetRect: nextWorkingSetActive ? workingSetRect : null } : previous))
    }
    const handleUp = (upEvent: PointerEvent) => finish(false, upEvent.clientX, upEvent.clientY)
    const handleCancel = () => finish(true)
    const handleKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== 'Escape') return
      keyEvent.preventDefault()
      finish(true)
    }

    cleanupRef.current = () => finish(true)
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', handleCancel)
    window.addEventListener('blur', handleCancel)
    window.addEventListener('keydown', handleKey)
  }, [])

  const overlayState = useMemo<WorkspaceDropOverlayState | null>(() => {
    if (!drag) return null
    if (drag.workingSetRect) {
      return {
        mode: 'workingSet',
        rect: drag.workingSetRect,
        zone: null,
        allowed: true,
        active: true,
        hintVisible: drag.hintVisible,
      }
    }
    if (!drag.target) return null
    const { target } = drag
    return {
      mode: 'panel',
      rect: target.rect,
      zone: target.zone,
      allowed: target.allowed,
      active: target.zone !== null,
      hintVisible: drag.hintVisible,
    }
  }, [drag])

  return { draggingPanelId: drag?.sourcePanelId ?? null, overlayState, startPanelDrag }
}

type ResolvedHtml5Drag = {
  overlay: Omit<WorkspaceDropOverlayState, 'hintVisible'>
  target: WorkspaceExternalDropTarget | null
  preventDefault: boolean
}

type UseCodeWorkspaceHtml5DropOptions = {
  enabled: boolean
  gridRef: RefObject<HTMLElement | null>
  hasPanels: boolean
  /** 无面板（宽视口占位区）或窄视口右缘落点/已隐藏抽屉时的回退落点区。 */
  getRailDropZone: () => RailDropZone | null
  onDrop: (paths: string[], target: WorkspaceExternalDropTarget, line: number | null) => void
  onWorkingSetDrop?: (paths: string[]) => void
}

export function useCodeWorkspaceHtml5Drop({ enabled, gridRef, hasPanels, getRailDropZone, onDrop, onWorkingSetDrop }: UseCodeWorkspaceHtml5DropOptions) {
  const optionsRef = useRef({ gridRef, hasPanels, getRailDropZone, onDrop, onWorkingSetDrop })
  optionsRef.current = { gridRef, hasPanels, getRailDropZone, onDrop, onWorkingSetDrop }
  const [overlayState, setOverlayState] = useState<WorkspaceDropOverlayState | null>(null)
  const overlayRef = useRef<WorkspaceDropOverlayState | null>(null)

  useEffect(() => {
    if (!enabled) return
    let hintTimer = 0
    let hintVisible = false

    const publish = (next: Omit<WorkspaceDropOverlayState, 'hintVisible'> | null) => {
      if (!next) {
        if (hintTimer) {
          window.clearTimeout(hintTimer)
          hintTimer = 0
        }
        hintVisible = false
        if (overlayRef.current) {
          overlayRef.current = null
          setOverlayState(null)
        }
        return
      }
      const withHint: WorkspaceDropOverlayState = { ...next, hintVisible }
      const previous = overlayRef.current
      const changed =
        !previous ||
        previous.mode !== withHint.mode ||
        previous.zone !== withHint.zone ||
        previous.allowed !== withHint.allowed ||
        previous.active !== withHint.active ||
        previous.hintVisible !== withHint.hintVisible ||
        previous.rect.left !== withHint.rect.left ||
        previous.rect.top !== withHint.rect.top ||
        previous.rect.width !== withHint.rect.width ||
        previous.rect.height !== withHint.rect.height
      if (changed) {
        overlayRef.current = withHint
        setOverlayState(withHint)
      }
      if (!hintVisible && !hintTimer) {
        hintTimer = window.setTimeout(() => {
          hintTimer = 0
          hintVisible = true
          const current = overlayRef.current
          if (!current) return
          const revealed: WorkspaceDropOverlayState = { ...current, hintVisible: true }
          overlayRef.current = revealed
          setOverlayState(revealed)
        }, WORKSPACE_DRAG_HINT_DELAY_MS)
      }
    }

    const isPathDrag = (event: DragEvent) => {
      if (isProjectPathDragActive()) return true
      const types = event.dataTransfer?.types
      if (!types) return false
      return Array.from(types).includes(PROJECT_PATH_DRAG_MIME)
    }

    const resolveDrag = (event: DragEvent): ResolvedHtml5Drag | null => {
      const { gridRef: currentGridRef, hasPanels: currentHasPanels, getRailDropZone: currentGetRailDropZone } = optionsRef.current
      const workingSetRect = getWorkingSetDropZoneRect()
      if (workingSetRect && pointInRect(event.clientX, event.clientY, workingSetRect)) {
        return {
          overlay: { mode: 'workingSet', rect: workingSetRect, zone: null, allowed: true, active: true },
          target: { kind: 'workingSet' },
          preventDefault: true,
        }
      }
      const grid = currentGridRef.current
      if (!grid) return null
      const gridRect = rectFromDomRect(grid.getBoundingClientRect())
      if (!pointInRect(event.clientX, event.clientY, gridRect)) return null

      if (currentHasPanels) {
        const panelTarget = computeWorkspaceDropTarget(event.clientX, event.clientY)
        if (panelTarget) {
          return {
            overlay: {
              mode: 'panel',
              rect: panelTarget.rect,
              zone: panelTarget.zone,
              allowed: panelTarget.allowed,
              active: panelTarget.zone !== null,
            },
            target: panelTarget.zone && panelTarget.allowed ? { kind: 'panel', panelId: panelTarget.panelId, zone: panelTarget.zone } : null,
            preventDefault: true,
          }
        }
      }

      const railZone = currentGetRailDropZone()
      if (!railZone) return null
      const inside = pointInRect(event.clientX, event.clientY, railZone.rect)
      return {
        overlay: {
          mode: 'empty',
          rect: railZone.rect,
          zone: null,
          allowed: railZone.allowed,
          active: inside,
        },
        target: inside && railZone.allowed ? { kind: railZone.placement === 'root' ? 'root' : 'append' } : null,
        preventDefault: inside,
      }
    }

    const handleDragOver = (event: DragEvent) => {
      if (!isPathDrag(event)) {
        publish(null)
        return
      }
      const resolved = resolveDrag(event)
      if (!resolved) {
        publish(null)
        return
      }
      if (resolved.preventDefault) {
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = resolved.target ? 'copy' : 'none'
      }
      publish(resolved.overlay)
    }

    const handleDrop = (event: DragEvent) => {
      if (!isPathDrag(event)) {
        publish(null)
        return
      }
      const resolved = resolveDrag(event)
      if (!resolved?.target) {
        publish(null)
        return
      }
      const paths = readProjectPathsFromDataTransfer(event.dataTransfer)
      if (paths.length === 0) {
        publish(null)
        endProjectPathDrag()
        return
      }
      event.preventDefault()
      const target = resolved.target
      publish(null)
      endProjectPathDrag()
      if (target.kind === 'workingSet') {
        optionsRef.current.onWorkingSetDrop?.(paths)
        return
      }
      const line = readProjectPathDragLine(event.dataTransfer)
      optionsRef.current.onDrop(paths, target, line)
    }

    const handleDragEnd = () => publish(null)
    const handleDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) publish(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') publish(null)
    }

    window.addEventListener('dragover', handleDragOver)
    window.addEventListener('drop', handleDrop)
    window.addEventListener('dragend', handleDragEnd)
    window.addEventListener('dragleave', handleDragLeave)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('dragover', handleDragOver)
      window.removeEventListener('drop', handleDrop)
      window.removeEventListener('dragend', handleDragEnd)
      window.removeEventListener('dragleave', handleDragLeave)
      window.removeEventListener('keydown', handleKeyDown)
      if (hintTimer) window.clearTimeout(hintTimer)
      overlayRef.current = null
      setOverlayState(null)
    }
  }, [enabled])

  return { overlayState }
}
