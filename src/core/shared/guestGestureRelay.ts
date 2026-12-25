/**
 * 访客页面的鼠标/键盘中继核心（HTML 预览 webview、内置浏览器 WebContentsView、
 * PDF/DOCX 预览 iframe 共用）。
 *
 * 访客有自己的事件文档，宿主的 mousemove/mouseup 会在这里断掉：
 * 把原始鼠标序列回传宿主后，右键手势、悬浮面板拖动、栏宽拖拽、应用级快捷键才能跨访客继续工作。
 *
 * 新增任何嵌入式预览页面时，只需调用本函数并提供对应通道的 relay：
 * - webview：`ipcRenderer.sendToHost`；
 * - WebContentsView：`ipcRenderer.send('browser-panel:guest-*')`；
 * - iframe：`window.parent.postMessage`。
 */

export interface GuestMouseRelayMessage {
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  clientX: number
  clientY: number
  screenX: number
  screenY: number
  button: number
  buttons: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export interface GuestShortcutRelayMessage {
  key: string
  code?: string
  shiftKey?: boolean
  altKey?: boolean
  /** 按住连发的重复按键：宿主据此忽略，避免全屏/面板被反复开关。 */
  repeat?: boolean
}

export interface GuestZoomRelayMessage {
  direction: 'in' | 'out' | 'reset'
}

/** 宿主关心的应用内快捷键：浏览器面板 / 终端集合面板开合，以及面板全屏。 */
const HOST_SHORTCUT_KEYS = new Set(['b', 'j', '`'])

/** Ctrl/Cmd+滚轮（不含 Alt）是宿主与访客共用的字号/页面缩放手势。 */
export function isCtrlWheelZoomEvent(event: WheelEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey
}

export function ctrlWheelZoomDirection(event: WheelEvent): 'in' | 'out' {
  return event.deltaY < 0 ? 'in' : 'out'
}

export interface GuestGestureRelay {
  sendMouse: (message: GuestMouseRelayMessage) => void
  sendShortcut: (message: GuestShortcutRelayMessage) => void
  /** 页面缩放复位（Ctrl/Cmd+0）与可选缩放步进。 */
  sendZoom?: (message: GuestZoomRelayMessage) => void
  /** opt-in：webview 没有 webContents 的 zoom-changed 事件，需在访客页中继 Ctrl/Cmd+滚轮。 */
  relayWheelZoom?: boolean
}

export function installGuestGestureRelay(relay: GuestGestureRelay): void {
  let rightDragActive = false
  let rightDragStartX = 0
  let rightDragStartY = 0
  // Ctrl/Cmd + 右键是宿主的拖拽手势（悬浮浏览器面板靠它移动）：页面自己的右键菜单
  // 会在按住时跳出来跟手势抢鼠标，所以这轮按键按下时就直接吃掉它。
  let ctrlRightPress = false

  const sendToHost = (event: MouseEvent): void => {
    relay.sendMouse({
      eventType: event.type as GuestMouseRelayMessage['eventType'],
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      button: event.button,
      buttons: event.buttons,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    })
  }

  window.addEventListener(
    'mousedown',
    (event) => {
      // Left clicks are forwarded so the host can run its outside-close logic
      // (context menu cards, popovers) while a preview is focused.
      ctrlRightPress = false
      if (event.button === 2) {
        rightDragActive = false
        ctrlRightPress = event.ctrlKey || event.metaKey
        rightDragStartX = event.clientX
        rightDragStartY = event.clientY
      } else if (event.button !== 0) {
        return
      }
      sendToHost(event)
    },
    true,
  )

  window.addEventListener(
    'mousemove',
    (event) => {
      const leftHeld = (event.buttons & 1) !== 0
      const rightHeld = (event.buttons & 2) !== 0
      // 左键拖拽（宿主栏宽拖拽拖进访客时按钮位为 1）也回传：宿主按 pointer 序列续拖。
      if (leftHeld && !rightHeld) {
        sendToHost(event)
        return
      }
      if (!rightHeld) return
      if (!rightDragActive && Math.hypot(event.clientX - rightDragStartX, event.clientY - rightDragStartY) >= 8) rightDragActive = true
      sendToHost(event)
    },
    true,
  )

  window.addEventListener(
    'mouseup',
    (event) => {
      if (event.button === 0 || event.button === 2) sendToHost(event)
    },
    true,
  )

  window.addEventListener(
    'contextmenu',
    (event) => {
      if (rightDragActive || ctrlRightPress) event.preventDefault()
      ctrlRightPress = false
      sendToHost(event)
      rightDragActive = false
    },
    true,
  )

  // 访客页面拥有键盘焦点时宿主收不到 keydown：只转发应用级键位，Shift/Alt 原样透传，
  // 由宿主按用户配置的加速键匹配。网页自己已处理（defaultPrevented）的按键不接管。
  // 两个例外：F11（面板全屏，不带 Ctrl/Cmd）与 Esc（退出「只看网页」全屏）。
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return
    if (event.key === 'Escape') {
      relay.sendShortcut({ key: 'escape', repeat: event.repeat })
      return
    }
    const isFullscreenKey = event.key === 'F11'
    if (!isFullscreenKey && !(event.ctrlKey || event.metaKey)) return
    const isBackquote = event.code === 'Backquote'
    if (!isFullscreenKey && !isBackquote && !HOST_SHORTCUT_KEYS.has(event.key.toLowerCase())) return
    relay.sendShortcut({
      key: isFullscreenKey ? 'f11' : isBackquote ? '`' : event.key.toLowerCase(),
      code: event.code,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      repeat: event.repeat,
    })
  })

  const sendZoom = relay.sendZoom
  if (!sendZoom) return
  // Ctrl/Cmd+0 复位页面缩放。
  window.addEventListener(
    'keydown',
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.key !== '0' && event.code !== 'Digit0' && event.code !== 'Numpad0') return
      event.preventDefault()
      sendZoom({ direction: 'reset' })
    },
    true,
  )
  // 内置浏览器 WebContentsView 由主进程监听 zoom-changed；HTML 预览 webview 没有该事件，需在此中继滚轮。
  if (relay.relayWheelZoom) {
    window.addEventListener(
      'wheel',
      (event) => {
        if (!isCtrlWheelZoomEvent(event)) return
        event.preventDefault()
        event.stopPropagation()
        sendZoom({ direction: ctrlWheelZoomDirection(event) })
      },
      { passive: false, capture: true },
    )
  }
}
