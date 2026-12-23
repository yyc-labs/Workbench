import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { endProjectPathDrag, isProjectPathDragActive, PROJECT_PATH_DRAG_MIME, readProjectPathDragLine, readProjectPathsFromDataTransfer } from './code.treeDrag'
import { canSplitPanelRect, type DropRectLike, resolveWorkspaceDropZone, type WorkspaceDropZone } from './code.workspaceRailModel'

export const WORKSPACE_DRAG_ACTIVATION_THRESHOLD = 5
export const WORKSPACE_DRAG_HINT_DELAY_MS = 500

export type WorkingSetDropSubZone = 'create' | 'append'

export type WorkspaceDropOverlayState = {
  mode: 'panel' | 'panelMerge' | 'empty' | 'workingSet'
  rect: DropRectLike
  zone: WorkspaceDropZone | null
  /** 当前目标是否允许放置（容量守卫；空态还要求指针在落点区内）。 */
  allowed: boolean
  /** 指针是否正落在有效落点区域（空态 placeholder / 面板命中）。 */
  active: boolean
  hintVisible: boolean
  /** workingSet 双区：下方「追加到当前工作集」的矩形；无则退回单卡。 */
  appendRect?: DropRectLike | null
  /** workingSet 双区当前命中的子区。 */
  subZone?: WorkingSetDropSubZone
  /** 是否存在激活工作集（决定追加区是否可用）。 */
  appendAllowed?: boolean
}

export type WorkspacePanelDropTarget = {
  panelId: string
  zone: WorkspaceDropZone | null
  rect: DropRectLike
  allowed: boolean
  /** 终端面板中心区域不参与「并入面板」：让事件穿透给内嵌终端的路径粘贴落点。 */
  terminal?: boolean
}

export type RailDropZone = {
  rect: DropRectLike
  allowed: boolean
  placement: 'root' | 'append'
}

export type WorkspaceExternalDropTarget = { kind: 'panel'; panelId: string; zone: WorkspaceDropZone } | { kind: 'mergePanel'; panelId: string } | { kind: 'root' } | { kind: 'append' } | { kind: 'workingSet' } | { kind: 'workingSetAppend' }

export function rectFromDomRect(rect: DOMRect | { left: number; top: number; width: number; height: number }): DropRectLike {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

export type WorkingSetDropZones = {
  /** 整块落点（文件树面板）；上半区 = 新建工作集。 */
  whole: DropRectLike
  /** 下方「追加到当前工作集」子区（占整块高度的 1/4，仅拖拽时由 overlay 绘制）。 */
  append: DropRectLike | null
}

/**
 * 左侧文件树面板作为工作集落点：上方 3/4 = 新建工作集，下方 1/4 = 追加到当前工作集。
 * 追加区不常驻 DOM，仅在拖拽时由 overlay 按几何切分绘制高亮占位；无需 scoped 查询跨 aside 的元素。
 */
export function getWorkingSetDropZones(): WorkingSetDropZones | null {
  if (typeof document === 'undefined') return null
  const zone = document.querySelector<HTMLElement>('[data-working-set-drop-zone]')
  if (!zone || zone.closest('[data-workspace-hidden="true"]')) return null
  const whole = rectFromDomRect(zone.getBoundingClientRect())
  const appendHeight = whole.height * 0.25
  const append: DropRectLike = {
    left: whole.left,
    top: whole.top + whole.height - appendHeight,
    width: whole.width,
    height: appendHeight,
  }
  return { whole, append }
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
      terminal: element.dataset.workspacePanelKind === 'terminal',
    }
  }
  return null
}

export function useWorkspacePanelPointerDrag(onMove: (sourcePanelId: string, targetPanelId: string, zone: WorkspaceDropZone) => void, onExternalDrop?: (clientX: number, clientY: number, subZone: WorkingSetDropSubZone) => void) {
  const onMoveRef = useRef(onMove)
  onMoveRef.current = onMove
  const onExternalDropRef = useRef(onExternalDrop)
  onExternalDropRef.current = onExternalDrop
  const [drag, setDrag] = useState<{
    sourcePanelId: string
    target: WorkspacePanelDropTarget | null
    workingSetRect: DropRectLike | null
    workingSetSubZone: WorkingSetDropSubZone
    workingSetAppendRect: DropRectLike | null
    hintVisible: boolean
  } | null>(null)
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
    let workingSetSubZone: WorkingSetDropSubZone = 'create'
    let workingSetAppendRect: DropRectLike | null = null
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
        onExternalDropRef.current(dropX, dropY, workingSetSubZone)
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
        setDrag({ sourcePanelId, target: null, workingSetRect: null, workingSetSubZone: 'create', workingSetAppendRect: null, hintVisible: false })
        hintTimer = window.setTimeout(() => {
          setDrag((previous) => (previous && previous.sourcePanelId === sourcePanelId ? { ...previous, hintVisible: true } : previous))
        }, WORKSPACE_DRAG_HINT_DELAY_MS)
      }
      lastX = moveEvent.clientX
      lastY = moveEvent.clientY
      const zones = getWorkingSetDropZones()
      const nextWorkingSetActive = Boolean(zones && pointInRect(moveEvent.clientX, moveEvent.clientY, zones.whole))
      workingSetActive = nextWorkingSetActive
      workingSetSubZone = zones?.append && pointInRect(moveEvent.clientX, moveEvent.clientY, zones.append) ? 'append' : 'create'
      workingSetAppendRect = nextWorkingSetActive ? (zones?.append ?? null) : null
      const nextTarget = nextWorkingSetActive ? null : computeWorkspaceDropTarget(moveEvent.clientX, moveEvent.clientY, sourcePanelId)
      target = nextTarget
      setDrag((previous) => (previous ? { ...previous, target: nextTarget, workingSetRect: nextWorkingSetActive ? (zones?.whole ?? null) : null, workingSetSubZone, workingSetAppendRect } : previous))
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
        subZone: drag.workingSetSubZone,
        appendRect: drag.workingSetAppendRect,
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
  onWorkingSetDrop?: (paths: string[], target: WorkspaceExternalDropTarget) => void
  /** 是否存在激活工作集：决定工作集落点下方「追加区」是否可用。 */
  hasActiveWorkingSet?: boolean
}

export function useCodeWorkspaceHtml5Drop({ enabled, gridRef, hasPanels, getRailDropZone, onDrop, onWorkingSetDrop, hasActiveWorkingSet }: UseCodeWorkspaceHtml5DropOptions) {
  const optionsRef = useRef({ gridRef, hasPanels, getRailDropZone, onDrop, onWorkingSetDrop, hasActiveWorkingSet })
  optionsRef.current = { gridRef, hasPanels, getRailDropZone, onDrop, onWorkingSetDrop, hasActiveWorkingSet }
  const [overlayState, setOverlayState] = useState<WorkspaceDropOverlayState | null>(null)
  const overlayRef = useRef<WorkspaceDropOverlayState | null>(null)

  useEffect(() => {
    if (!enabled) return
    let hintTimer = 0
    let hintVisible = false
    // 文件树拖出 Workbench 的工作集落点门控（拖拽会话级）：
    // 起点在文件树面板内时不显示「松手保存为工作集」也不接管落点，必须先离开文件树面板再回来才生效，
    // 避免树内起拖（误触/想拖去别处）就弹出整树工作集落点。
    let dragSessionActive = false
    let workingSetSuppressed = false

    const resetDragSession = () => {
      dragSessionActive = false
      workingSetSuppressed = false
    }

    const insideWorkingSetWhole = (event: DragEvent) => {
      const zones = getWorkingSetDropZones()
      return Boolean(zones && pointInRect(event.clientX, event.clientY, zones.whole))
    }

    const updateWorkingSetGate = (event: DragEvent) => {
      if (!dragSessionActive) {
        dragSessionActive = true
        workingSetSuppressed = insideWorkingSetWhole(event)
        return
      }
      if (workingSetSuppressed && !insideWorkingSetWhole(event)) workingSetSuppressed = false
    }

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
        previous.subZone !== withHint.subZone ||
        previous.appendAllowed !== withHint.appendAllowed ||
        previous.appendRect?.left !== withHint.appendRect?.left ||
        previous.appendRect?.top !== withHint.appendRect?.top ||
        previous.appendRect?.width !== withHint.appendRect?.width ||
        previous.appendRect?.height !== withHint.appendRect?.height ||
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
      // 弹窗（管理列表 / 折叠树卡片等 portal 浮层）内的落点由弹窗自己处理，
      // 不能让全局工作区落点再消费一次同一份拖拽载荷。
      if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return null
      const { gridRef: currentGridRef, hasPanels: currentHasPanels, getRailDropZone: currentGetRailDropZone, hasActiveWorkingSet } = optionsRef.current
      const workingSetZones = getWorkingSetDropZones()
      if (workingSetZones && pointInRect(event.clientX, event.clientY, workingSetZones.whole)) {
        const subZone: WorkingSetDropSubZone = workingSetZones.append && pointInRect(event.clientX, event.clientY, workingSetZones.append) ? 'append' : 'create'
        return {
          overlay: {
            mode: 'workingSet',
            rect: workingSetZones.whole,
            zone: null,
            allowed: subZone === 'create' || Boolean(hasActiveWorkingSet),
            active: true,
            subZone,
            appendRect: workingSetZones.append,
            appendAllowed: Boolean(hasActiveWorkingSet),
          },
          target: { kind: subZone === 'append' ? 'workingSetAppend' : 'workingSet' },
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
          // 四边落点优先：命中可拆分区才拆分新面板；中间区域（zone=null）改为并入该面板。
          if (panelTarget.zone && panelTarget.allowed) {
            return {
              overlay: {
                mode: 'panel',
                rect: panelTarget.rect,
                zone: panelTarget.zone,
                allowed: true,
                active: true,
              },
              target: { kind: 'panel', panelId: panelTarget.panelId, zone: panelTarget.zone },
              preventDefault: true,
            }
          }
          if (!panelTarget.zone) {
            // 终端面板中心落点：不并入、不拦截，交给内嵌 Terminal 自己的路径粘贴 drop 处理。
            if (panelTarget.terminal) return null
            return {
              overlay: { mode: 'panelMerge', rect: panelTarget.rect, zone: null, allowed: true, active: true },
              target: { kind: 'mergePanel', panelId: panelTarget.panelId },
              preventDefault: true,
            }
          }
          return {
            overlay: {
              mode: 'panel',
              rect: panelTarget.rect,
              zone: panelTarget.zone,
              allowed: false,
              active: true,
            },
            target: null,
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
        resetDragSession()
        publish(null)
        return
      }
      updateWorkingSetGate(event)
      if (workingSetSuppressed && insideWorkingSetWhole(event)) {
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
        // 落点在 Monaco 面板内：本 handler 在捕获阶段先于 Monaco 的 domNode drop/dragover 执行，
        // stopPropagation 让 Monaco 收不到事件，既不在文本里插入路径，又把路径丢给面板打开。
        event.stopPropagation()
        if (event.dataTransfer) event.dataTransfer.dropEffect = resolved.target && resolved.overlay.allowed ? 'copy' : 'none'
      }
      publish(resolved.overlay)
    }

    const handleDrop = (event: DragEvent) => {
      if (!isPathDrag(event)) {
        resetDragSession()
        publish(null)
        return
      }
      updateWorkingSetGate(event)
      if (workingSetSuppressed && insideWorkingSetWhole(event)) {
        resetDragSession()
        publish(null)
        return
      }
      const resolved = resolveDrag(event)
      resetDragSession()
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
      // 捕获阶段拦掉事件：面板内 Monaco 不会把路径当文本插入，仅由落点逻辑在面板里打开。
      event.preventDefault()
      event.stopPropagation()
      const target = resolved.target
      publish(null)
      endProjectPathDrag()
      if (target.kind === 'workingSet' || target.kind === 'workingSetAppend') {
        optionsRef.current.onWorkingSetDrop?.(paths, target)
        return
      }
      const line = readProjectPathDragLine(event.dataTransfer)
      optionsRef.current.onDrop(paths, target, line)
    }

    const handleDragStart = () => resetDragSession()
    const handleDragEnd = () => {
      resetDragSession()
      publish(null)
    }
    const handleDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) {
        // 指针拖出窗口（坐标贴边/出界）也算离开文件树范围：再回来时允许工作集落点。
        const outsideWindow = event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight
        if (outsideWindow && workingSetSuppressed) workingSetSuppressed = false
        publish(null)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      resetDragSession()
      publish(null)
    }

    // 捕获阶段监听：必须早于 Monaco 绑在 domNode 上的 drop/dragover（冒泡阶段）执行，
    // 命中落点时 stopPropagation 才能阻止 Monaco 把路径当文本插入。
    // dragstart 捕获重置：某次拖拽落到 Monaco 被 stopPropagation、拖出窗口或 Escape 取消时，
    // drop/dragend 可能不到达，残留的 workingSetSuppressed=false 会让下一次树内起拖直接显示工作集落点。
    window.addEventListener('dragstart', handleDragStart, true)
    window.addEventListener('dragover', handleDragOver, true)
    window.addEventListener('drop', handleDrop, true)
    window.addEventListener('dragend', handleDragEnd, true)
    window.addEventListener('dragleave', handleDragLeave)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('dragstart', handleDragStart, true)
      window.removeEventListener('dragover', handleDragOver, true)
      window.removeEventListener('drop', handleDrop, true)
      window.removeEventListener('dragend', handleDragEnd, true)
      window.removeEventListener('dragleave', handleDragLeave)
      window.removeEventListener('keydown', handleKeyDown)
      if (hintTimer) window.clearTimeout(hintTimer)
      overlayRef.current = null
      setOverlayState(null)
    }
  }, [enabled])

  return { overlayState }
}
