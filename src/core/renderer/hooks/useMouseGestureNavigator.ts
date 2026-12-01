import { useEffect, useMemo, useRef, useState } from 'react'
import { type NavigateFunction, useLocation, useNavigate } from 'react-router-dom'
import type { ProjectPanePreloadHandle } from '../components/ProjectPaneTabs'
import { translate, useLocale } from '../i18n'
import {
  GESTURE_ACTIVATE_DISTANCE as ACTIVATE_DISTANCE,
  GESTURE_ANGLE_RATIO as ANGLE_RATIO,
  computeHistorySteps,
  computeTrajectoryStats,
  detectCircleGesture,
  GESTURE_JITTER_LOCK_DISTANCE,
  type GesturePoint,
  GESTURE_HISTORY_STEP_DISTANCE as HISTORY_STEP_DISTANCE_FALLBACK,
  GESTURE_HORIZONTAL_THRESHOLD as HORIZONTAL_THRESHOLD,
  isScribble,
  isStraightSwipe,
  GESTURE_MAX_POINTS as MAX_POINTS,
  resolveHistoryScrub,
  GESTURE_SAMPLE_MIN_DISTANCE as SAMPLE_MIN_DISTANCE,
  GESTURE_VERTICAL_DOWN_THRESHOLD as VERTICAL_DOWN_THRESHOLD,
} from '../lib/mouseGestureRecognition'
import { preloadProjectPane } from '../lib/projectPagePreload'
import { resolveProjectDetailGestureTarget } from '../lib/projectPaneNavigation'
import { type HistoryJumpAction, type HomeTabState, planHistoryJumps, selectHistoryTarget, selectHistoryTrail } from '../lib/routeHistoryJump'
import type { RouteHistoryStack } from '../lib/routeHistoryStack'
import { useAppStore } from '../stores/appStore'

export type HistoryGesturePreview = {
  direction: 'back' | 'forward'
  /** 本次横滑换算出的跳转步数，该方向没有目标时为 0。 */
  steps: number
  currentPath: string
  targetPath: string | null
  /** 当前格到目标格之间经过的路由（从当前往外），让轨道能逐格铺出中间页而不只是一个省略号。 */
  trail: string[]
  /** 目标是按路由结构补进来的**项目面板**（四个之一）：可以在拖动时预热，松手直达。 */
  preload: boolean
  /** 目标所属的项目面板名，非项目面板目标为 null。 */
  targetPane: string | null
  /** 那一格怎么落：真实历史位移、结构补页，还是只把首页标签切回默认。 */
  targetAction: HistoryJumpAction | null
  /** 圆环锚点之后的横向位移（绝对值）：只用来判断是否已经脱离死区、可以锁方向。 */
  pull: number
}

export type MouseGestureHint = {
  visible: boolean
  label: string
  status: 'pending' | 'ready' | 'invalid'
  action: 'back' | 'forward' | 'recent' | 'toggleProjectHeader' | 'toggleTerminal' | 'history' | null
  points: GesturePoint[]
  cursor: GesturePoint | null
  history: HistoryGesturePreview | null
}

type GesturePreview = {
  status: 'pending' | 'ready' | 'invalid'
  action: 'back' | 'forward' | 'recent' | 'toggleProjectHeader' | 'toggleTerminal' | 'history' | null
  label: string
  history?: HistoryGesturePreview | null
}

type GestureLocale = ReturnType<typeof useLocale>

const EMPTY_HINT: MouseGestureHint = {
  visible: false,
  label: '',
  status: 'pending',
  action: null,
  points: [],
  cursor: null,
  history: null,
}

const RECENT_GESTURE_ALLOW_SELECTOR = '[data-allow-recent-gesture="true"]'
const RECENT_GESTURE_IGNORE_SELECTOR = ['button', 'a', 'input', 'textarea', 'select', '[contenteditable="true"]', '.xterm', '[role="dialog"]'].join(', ')
const GESTURE_ACTIVE_CLASS_NAME = 'gesture-active'

/**
 * 回到首页并复位成默认标签。已经停在首页时必须 replace：push 一个同样的 '/' 会把路由器的
 * forward 尾巴截掉，历史轨道里那些「前进可到」的页面就全变成幽灵目标。
 */
export function navigateHomeWithStartupDefaultReset(navigate: NavigateFunction, currentPathname: string): void {
  navigate('/', {
    replace: currentPathname === '/',
    state: {
      gestureResetToStartupDefault: Date.now(),
    },
  })
}

function shouldSkipRecentGesture(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest(RECENT_GESTURE_ALLOW_SELECTOR)) return false
  return Boolean(target.closest(RECENT_GESTURE_IGNORE_SELECTOR))
}

function isRecentProjectDrawerOpen(): boolean {
  return Boolean(document.querySelector('[data-recent-project-drawer-open="true"]'))
}

function isProjectDetailRoute(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean)
  return segments[0] === 'project' && segments.length >= 2
}

function translateGesture(locale: GestureLocale, key: string, values?: Record<string, string | number>): string {
  return translate(locale, key as never, values)
}

/**
 * 画圈确认之后开出来的多步跳转预览：圆环闭合点是本段的原点，
 * 松手前向左 = 后退、向右 = 前进，离原点越远步数越多。
 *
 * 三种状态：该方向完全没有目标 → 无效态；有目标但手还停在死区 → 待选择；
 * 否则给出「松开后前进/后退 N 步」。目标先取真实历史，见底后按路由结构补充
 * （见 lib/routeHistoryJump），补进来的项目面板在预览时就顺手预热。
 */
function toHistoryPreview(locale: GestureLocale, anchor: GesturePoint, fallbackDirection: 'back' | 'forward', cursorX: number, history: RouteHistoryStack, pathname: string, homeTab: HomeTabState | null, stepDistance: number): GesturePreview {
  const plan = planHistoryJumps(history, pathname, homeTab)
  const scrub = resolveHistoryScrub(anchor.x, cursorX, fallbackDirection)
  const targets = scrub.direction === 'back' ? plan.back : plan.forward
  const steps = computeHistorySteps(scrub.travel, targets.length, stepDistance)
  const target = selectHistoryTarget(plan, scrub.direction, steps)

  const preview: HistoryGesturePreview = {
    direction: scrub.direction,
    steps: target ? steps : 0,
    currentPath: plan.currentPath,
    targetPath: target?.path ?? null,
    trail: target ? selectHistoryTrail(plan, scrub.direction, steps) : [],
    preload: target ? target.action !== 'delta' && target.pane !== null : false,
    targetPane: target?.pane ?? null,
    targetAction: target?.action ?? null,
    pull: scrub.travel,
  }

  if (targets.length === 0) {
    return {
      status: 'invalid',
      action: 'history',
      label: translateGesture(locale, scrub.direction === 'back' ? 'common.mouseGesture.invalidNoHistoryBack' : 'common.mouseGesture.invalidNoHistoryForward'),
      history: preview,
    }
  }

  if (!target) {
    return {
      status: 'pending',
      action: 'history',
      label: translateGesture(locale, 'common.mouseGesture.continueHistoryScrub'),
      history: preview,
    }
  }

  return {
    status: 'ready',
    action: 'history',
    label: translateGesture(locale, scrub.direction === 'back' ? 'common.mouseGesture.releaseHistoryBack' : 'common.mouseGesture.releaseHistoryForward', { count: steps }),
    history: preview,
  }
}

/** 传给预览层的上下文：圆环锚点是控件原点，history + pathname + 首页标签状态用来摊平目标列表。 */
type HistoryContext = {
  anchor: GesturePoint | null
  direction: 'back' | 'forward'
  history: RouteHistoryStack
  pathname: string
  cursorX: number
  homeTab: HomeTabState | null
  stepDistance: number
}

function toPreview(locale: GestureLocale, dx: number, dy: number, points: GesturePoint[], allowRecentGesture: boolean, recentDrawerOpen: boolean, isHeaderGesture: boolean, ctx: HistoryContext): GesturePreview {
  // 一旦画圈确认，本次手势就走多步跳转语义，不再回落上滑/单步横滑/抽屉。
  if (!isHeaderGesture && ctx.anchor) {
    return toHistoryPreview(locale, ctx.anchor, ctx.direction, ctx.cursorX, ctx.history, ctx.pathname, ctx.homeTab, ctx.stepDistance)
  }

  if (isHeaderGesture) {
    // Ctrl/Cmd + right-drag: reserved for the project header toggle, so
    // horizontal navigation, the recent drawer, and circles do not apply.
    if (isScribble(computeTrajectoryStats(points))) {
      return {
        status: 'invalid',
        action: null,
        label: translateGesture(locale, 'common.mouseGesture.invalidScribble'),
      }
    }
    const absX = Math.abs(dx)
    const absY = Math.abs(dy)
    const straight = isStraightSwipe(computeTrajectoryStats(points))
    if (straight && dy >= VERTICAL_DOWN_THRESHOLD && dy >= absX * ANGLE_RATIO) {
      return {
        status: 'ready',
        action: 'toggleProjectHeader',
        label: translateGesture(locale, 'common.mouseGesture.releaseToggleProjectHeader'),
      }
    }
    if (dy > ACTIVATE_DISTANCE && absY > absX * 1.05) {
      return {
        status: 'pending',
        action: null,
        label: translateGesture(locale, 'common.mouseGesture.continueDownToggleProjectHeader'),
      }
    }
    return {
      status: 'invalid',
      action: null,
      label: translateGesture(locale, 'common.mouseGesture.invalidScribble'),
    }
  }

  const stats = computeTrajectoryStats(points)
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  const straight = isStraightSwipe(stats)

  if (allowRecentGesture && straight && dy >= VERTICAL_DOWN_THRESHOLD && dy >= absX * ANGLE_RATIO) {
    return {
      status: 'ready',
      action: 'recent',
      label: recentDrawerOpen ? translateGesture(locale, 'common.mouseGesture.releaseCloseRecentProjects') : translateGesture(locale, 'common.mouseGesture.releaseOpenRecentProjects'),
    }
  }

  // 上滑：开合 Ctrl+J 终端集合面板（与下滑的最近项目抽屉互斥）。
  if (straight && dy <= -VERTICAL_DOWN_THRESHOLD && -dy >= absX * ANGLE_RATIO) {
    return {
      status: 'ready',
      action: 'toggleTerminal',
      label: translateGesture(locale, 'common.mouseGesture.releaseToggleTerminal'),
    }
  }

  if (straight && absX >= HORIZONTAL_THRESHOLD && absX >= absY * ANGLE_RATIO) {
    const action = dx < 0 ? 'back' : 'forward'
    return {
      status: 'ready',
      action,
      label: action === 'back' ? translateGesture(locale, 'common.mouseGesture.releaseBack') : translateGesture(locale, 'common.mouseGesture.releaseForward'),
    }
  }

  if (isScribble(stats)) {
    return {
      status: 'invalid',
      action: null,
      label: translateGesture(locale, 'common.mouseGesture.invalidScribble'),
    }
  }

  if (allowRecentGesture && dy > ACTIVATE_DISTANCE && absY > absX * 1.05) {
    return {
      status: 'pending',
      action: 'recent',
      label: recentDrawerOpen ? translateGesture(locale, 'common.mouseGesture.continueDownCloseRecentProjects') : translateGesture(locale, 'common.mouseGesture.continueDownOpenRecentProjects'),
    }
  }

  if (-dy > ACTIVATE_DISTANCE && absY > absX * 1.05) {
    return {
      status: 'pending',
      action: 'toggleTerminal',
      label: translateGesture(locale, 'common.mouseGesture.continueUpToggleTerminal'),
    }
  }

  if (absY > absX * 1.05 && absY >= ACTIVATE_DISTANCE * 2) {
    return {
      status: 'invalid',
      action: null,
      label: allowRecentGesture ? translateGesture(locale, 'common.mouseGesture.invalidDownHorizontalCircle') : translateGesture(locale, 'common.mouseGesture.invalidHorizontalCircle'),
    }
  }

  if (absX < HORIZONTAL_THRESHOLD * 0.45) {
    return {
      status: 'pending',
      action: dx < 0 ? 'back' : 'forward',
      label: translateGesture(locale, 'common.mouseGesture.continueHorizontalCircle'),
    }
  }

  return {
    status: 'invalid',
    action: dx < 0 ? 'back' : 'forward',
    label: translateGesture(locale, 'common.mouseGesture.invalidTooShort'),
  }
}

export function useMouseGestureNavigator(): MouseGestureHint {
  const location = useLocation()
  const navigate = useNavigate()
  const locale = useLocale()
  const routeHistory = useAppStore((s) => s.routeHistory)
  const homeClassifierFilter = useAppStore((s) => s.homeClassifierFilter)
  const startupDefaultFilter = useAppStore((s) => s.config.startupDefaultFilter)
  const resetHomeToStartupDefault = useAppStore((s) => s.resetHomeToStartupDefault)
  const homeTab = useMemo<HomeTabState>(() => ({ current: homeClassifierFilter, defaultFilter: startupDefaultFilter }), [homeClassifierFilter, startupDefaultFilter])
  // 每格像素数由用户在「设置 → 右键手势」里调，没配过时用兜底值。
  const gestureStepDistance = useAppStore((s) => s.config.gestureHistoryStepDistance ?? HISTORY_STEP_DISTANCE_FALLBACK)
  const [hint, setHint] = useState<MouseGestureHint>(EMPTY_HINT)
  const stateRef = useRef({
    tracking: false,
    activated: false,
    moved: false,
    startLocked: false,
    isHeaderGesture: false,
    ignoreRecentInThisGesture: false,
    isDetailRouteAtStart: false,
    recentDrawerOpenAtStart: false,
    historyAnchor: null as GesturePoint | null,
    historyDirection: 'back' as 'back' | 'forward',
    panePreload: null as ProjectPanePreloadHandle | null,
    preloadedPane: null as string | null,
    rawStartX: 0,
    rawStartY: 0,
    startX: 0,
    startY: 0,
    lastDx: 0,
    lastDy: 0,
    lastSampleX: 0,
    lastSampleY: 0,
    points: [] as GesturePoint[],
  })
  const frameRef = useRef<number | null>(null)
  const nextHintRef = useRef(hint)
  const suppressContextMenuRef = useRef(false)
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const setGestureActive = (active: boolean) => {
      document.body.classList.toggle(GESTURE_ACTIVE_CLASS_NAME, active)
    }

    const hideHintImmediately = () => {
      nextHintRef.current = EMPTY_HINT
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      setHint(EMPTY_HINT)
    }

    const flushHint = () => {
      frameRef.current = null
      setHint(nextHintRef.current)
    }

    const scheduleHint = (next: MouseGestureHint) => {
      nextHintRef.current = next
      if (frameRef.current !== null) return
      frameRef.current = window.requestAnimationFrame(flushHint)
    }

    const clearHint = () => {
      scheduleHint(EMPTY_HINT)
    }

    const clearSuppressTimer = () => {
      if (suppressTimerRef.current) {
        clearTimeout(suppressTimerRef.current)
        suppressTimerRef.current = null
      }
    }

    const armSuppressContextMenu = () => {
      suppressContextMenuRef.current = true
      clearSuppressTimer()
      suppressTimerRef.current = setTimeout(() => {
        suppressContextMenuRef.current = false
      }, 450)
    }

    const cancelPanePreload = () => {
      const state = stateRef.current
      state.panePreload?.cancel()
      state.panePreload = null
      state.preloadedPane = null
    }

    const resetTrackingState = () => {
      const state = stateRef.current
      setGestureActive(false)
      state.tracking = false
      state.activated = false
      state.moved = false
      state.startLocked = false
      state.isHeaderGesture = false
      state.ignoreRecentInThisGesture = false
      state.isDetailRouteAtStart = false
      state.recentDrawerOpenAtStart = false
      state.historyAnchor = null
      state.historyDirection = 'back'
      cancelPanePreload()
      state.points = []
    }

    // 页面数据加载占满主线程时，buttons=0 的 mousemove 会被排队处理，而 mouseup 其实已经在队列里；
    // 立即放弃会把手势整个丢掉。延迟兜底放弃：宽限期内收到 mouseup 就正常完成，收不到再清理。
    const RELEASE_GRACE_MS = 250
    let releaseGraceTimer: number | null = null
    const clearReleaseGrace = () => {
      if (releaseGraceTimer !== null) {
        window.clearTimeout(releaseGraceTimer)
        releaseGraceTimer = null
      }
    }
    const scheduleReleaseGraceAbort = () => {
      if (releaseGraceTimer !== null) return
      releaseGraceTimer = window.setTimeout(() => {
        releaseGraceTimer = null
        resetTrackingState()
        clearHint()
      }, RELEASE_GRACE_MS)
    }

    /**
     * 舞台上正亮着没访问过的项目面板（见 PROJECT_PANES）时，趁拖动先把那个面板的模块拉起来
     * （intent 走 220ms 防抖），松手时多半已经就绪；换目标或手势结束由 cancelPanePreload 收尾。
     * 学习中心/Markdown/设置这些结构补页不在预热范围内：它们本来就已在首屏路由里，预热没有收益。
     */
    const warmPreviewedPane = (preview: HistoryGesturePreview | null) => {
      const state = stateRef.current
      const pane = preview?.preload ? preview.targetPane : null
      if (!pane || pane === state.preloadedPane) return
      cancelPanePreload()
      state.preloadedPane = pane
      state.panePreload = preloadProjectPane(pane, { intent: 'intent' })
    }

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 2) return
      clearReleaseGrace()
      const isHeaderGesture = e.ctrlKey || e.metaKey
      // Ctrl/Cmd + right-drag toggles the project header. Pages mounting a
      // SidebarGestureHost capture this sequence in the capture phase and own
      // it entirely, so this handler only sees it on pages without one.
      if (isHeaderGesture && !isProjectDetailRoute(location.pathname)) return
      const detailRoute = isProjectDetailRoute(location.pathname)
      setGestureActive(true)
      stateRef.current.tracking = true
      stateRef.current.activated = false
      stateRef.current.moved = false
      stateRef.current.startLocked = false
      stateRef.current.isHeaderGesture = isHeaderGesture
      stateRef.current.ignoreRecentInThisGesture = !isHeaderGesture && shouldSkipRecentGesture(e.target)
      stateRef.current.isDetailRouteAtStart = detailRoute
      stateRef.current.recentDrawerOpenAtStart = isRecentProjectDrawerOpen()
      stateRef.current.historyAnchor = null
      stateRef.current.historyDirection = 'back'
      stateRef.current.panePreload = null
      stateRef.current.preloadedPane = null
      stateRef.current.rawStartX = e.clientX
      stateRef.current.rawStartY = e.clientY
      stateRef.current.startX = e.clientX
      stateRef.current.startY = e.clientY
      stateRef.current.lastDx = 0
      stateRef.current.lastDy = 0
      stateRef.current.lastSampleX = e.clientX
      stateRef.current.lastSampleY = e.clientY
      stateRef.current.points = []
    }

    const advanceTrajectory = (x: number, y: number) => {
      const state = stateRef.current

      if (!state.activated && !state.startLocked) {
        const pressDrift = Math.hypot(x - state.rawStartX, y - state.rawStartY)
        if (pressDrift >= GESTURE_JITTER_LOCK_DISTANCE) {
          state.startX = x
          state.startY = y
          state.startLocked = true
          state.lastSampleX = x
          state.lastSampleY = y
        }
      }

      state.lastDx = x - state.startX
      state.lastDy = y - state.startY
      const movedDistance = Math.hypot(state.lastDx, state.lastDy)

      if (!state.activated) {
        if (movedDistance < ACTIVATE_DISTANCE) return
        state.activated = true
        state.moved = true
        state.points = [
          { x: state.startX, y: state.startY },
          { x, y },
        ]
        state.lastSampleX = x
        state.lastSampleY = y
      } else {
        const deltaSinceSample = Math.hypot(x - state.lastSampleX, y - state.lastSampleY)
        if (deltaSinceSample >= SAMPLE_MIN_DISTANCE) {
          state.points.push({ x, y })
          if (state.points.length > MAX_POINTS) {
            state.points.splice(0, state.points.length - MAX_POINTS)
          }
          state.lastSampleX = x
          state.lastSampleY = y
        }
      }
    }

    const onMouseMove = (e: MouseEvent) => {
      const state = stateRef.current
      if (!state.tracking) return
      const allowRecentGesture = !state.ignoreRecentInThisGesture

      if ((e.buttons & 2) === 0) {
        scheduleReleaseGraceAbort()
        return
      }
      clearReleaseGrace()

      // 主线程被数据加载占满时浏览器会把多次 mousemove 合并成最后一个事件，
      // 中间轨迹要靠 getCoalescedEvents 回放，否则画圈只剩一两个采样点、圆环识别必然失败。
      const coalesced = typeof (e as PointerEvent).getCoalescedEvents === 'function' ? (e as PointerEvent).getCoalescedEvents() : []
      for (const event of coalesced) advanceTrajectory(event.clientX, event.clientY)
      advanceTrajectory(e.clientX, e.clientY)

      if (!state.activated) return
      const cursor = { x: e.clientX, y: e.clientY }
      const gesturePoints = [...state.points, cursor]
      // 圆环闭合点锁定为横向控件的原点：门槛过后左右随便滑，
      // 原点右边是前进、左边是后退，离得越远步数越多。
      if (!state.historyAnchor && !state.isHeaderGesture && detectCircleGesture(gesturePoints)) {
        state.historyAnchor = cursor
      }
      const preview = toPreview(locale, state.lastDx, state.lastDy, gesturePoints, allowRecentGesture, state.recentDrawerOpenAtStart, state.isHeaderGesture, {
        anchor: state.historyAnchor,
        direction: state.historyDirection,
        history: routeHistory,
        pathname: location.pathname,
        cursorX: cursor.x,
        homeTab,
        stepDistance: gestureStepDistance,
      })
      // 死区内的手抖不改方向，只有真正拉开位移才锁定，卡片才不会在两个方向之间来回翻。
      if (preview.history && preview.history.pull > 0) state.historyDirection = preview.history.direction
      warmPreviewedPane(preview.history ?? null)
      scheduleHint({
        visible: true,
        label: preview.label,
        status: preview.status,
        action: preview.action,
        points: [...state.points],
        cursor,
        history: preview.history ?? null,
      })
    }

    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 2) return
      clearReleaseGrace()
      const state = stateRef.current
      if (!state.tracking) return
      setGestureActive(false)
      state.tracking = false
      const hadGestureMovement = state.activated
      cancelPanePreload()
      state.activated = false
      if (state.moved) {
        armSuppressContextMenu()
      }
      state.moved = false

      const dx = e.clientX - state.startX
      const dy = e.clientY - state.startY
      state.lastDx = dx
      state.lastDy = dy
      const absX = Math.abs(dx)
      const absY = Math.abs(dy)
      const releasedPoint = { x: e.clientX, y: e.clientY }
      const gesturePoints = state.points.length > 0 ? [...state.points, releasedPoint] : [{ x: state.startX, y: state.startY }, releasedPoint]
      const straight = isStraightSwipe(computeTrajectoryStats(gesturePoints))
      const segments = location.pathname.split('/').filter(Boolean)
      const isDetailRoute = segments[0] === 'project' && segments.length >= 2
      const passedHeaderDown = straight && dy >= VERTICAL_DOWN_THRESHOLD && dy >= absX * ANGLE_RATIO
      const passedDown = !state.ignoreRecentInThisGesture && straight && dy >= VERTICAL_DOWN_THRESHOLD && dy >= absX * ANGLE_RATIO
      const passedUp = straight && dy <= -VERTICAL_DOWN_THRESHOLD && -dy >= absX * ANGLE_RATIO
      const passedHorizontal = straight && absX >= HORIZONTAL_THRESHOLD && absX >= absY * ANGLE_RATIO

      if (hadGestureMovement && state.isHeaderGesture) {
        hideHintImmediately()
        if (isDetailRoute && passedHeaderDown) {
          window.dispatchEvent(new CustomEvent('app:toggle-project-header'))
        }
        state.points = []
        state.isHeaderGesture = false
        state.isDetailRouteAtStart = false
        state.recentDrawerOpenAtStart = false
        return
      }

      const anchor = state.historyAnchor
      const fallbackDirection = state.historyDirection
      state.historyAnchor = null
      state.historyDirection = 'back'

      if (hadGestureMovement && anchor) {
        hideHintImmediately()
        // 用松手那一刻的横坐标重算，取实时值而不是最后一次采样点，避免预览与落点差一格。
        const plan = planHistoryJumps(routeHistory, location.pathname, homeTab)
        const scrub = resolveHistoryScrub(anchor.x, releasedPoint.x, fallbackDirection)
        const capacity = scrub.direction === 'back' ? plan.back.length : plan.forward.length
        const target = selectHistoryTarget(plan, scrub.direction, computeHistorySteps(scrub.travel, capacity, gestureStepDistance))
        if (target) {
          if (target.pane) preloadProjectPane(target.pane, { intent: 'navigate' })
          if (target.action === 'homeDefault') {
            // 首页的标签是状态不是路由：只切标签、路由一步都不动，另一侧的历史尾巴才留得住。
            resetHomeToStartupDefault()
          } else {
            // 落到首页这一格等于回到默认标签，再按历史位移导航，POP 才能保住 forward 段。
            if (target.path === '/') resetHomeToStartupDefault()
            if (target.action === 'delta') {
              // 真实历史用 delta 精确落到预览那一格，松手后 forward 段仍然保留，可以左右来回翻历史。
              navigate(target.delta)
            } else {
              // 结构补进来的页面不在栈里：项目面板 replace，其它页面按新页面 push。
              navigate(target.path, { replace: target.action === 'replace' })
            }
          }
        }
        state.points = []
        return
      }

      if (hadGestureMovement && passedDown) {
        hideHintImmediately()
        window.dispatchEvent(new CustomEvent('app:toggle-recent-project-drawer'))
        state.points = []
        return
      }

      if (hadGestureMovement && passedUp) {
        hideHintImmediately()
        window.dispatchEvent(new CustomEvent('app:toggle-terminal-collection'))
        state.points = []
        return
      }

      if (hadGestureMovement && passedHorizontal) {
        hideHintImmediately()
        const isBack = dx < 0
        const isForward = dx > 0

        const gestureTarget = isDetailRoute ? resolveProjectDetailGestureTarget(location.pathname, isForward ? 'forward' : 'back') : null

        if (gestureTarget) {
          navigate(gestureTarget, { replace: true })
        } else if (isBack) {
          navigate(-1)
        } else {
          navigate(1)
        }
        state.points = []
        return
      }

      state.points = []
      state.isHeaderGesture = false
      state.ignoreRecentInThisGesture = false
      state.isDetailRouteAtStart = false
      state.recentDrawerOpenAtStart = false
      hideHintImmediately()
    }

    const onContextMenuCapture = (e: MouseEvent) => {
      const state = stateRef.current
      if (!suppressContextMenuRef.current && !(state.tracking && state.activated)) return
      e.preventDefault()
      e.stopPropagation()
      suppressContextMenuRef.current = false
      clearSuppressTimer()
    }

    const onWindowBlur = () => {
      clearReleaseGrace()
      resetTrackingState()
      hideHintImmediately()
    }

    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('contextmenu', onContextMenuCapture, true)
    window.addEventListener('blur', onWindowBlur)

    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('contextmenu', onContextMenuCapture, true)
      window.removeEventListener('blur', onWindowBlur)
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      nextHintRef.current = EMPTY_HINT
      clearReleaseGrace()
      setGestureActive(false)
      cancelPanePreload()
      clearSuppressTimer()
    }
  }, [gestureStepDistance, homeTab, locale, location.pathname, navigate, resetHomeToStartupDefault, routeHistory])

  return hint
}
