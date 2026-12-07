import { ipcRenderer } from 'electron'

type PreviewMouseGestureMessage = {
  type: 'preview:mouse-gesture'
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  clientX: number
  clientY: number
  button: number
  buttons: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

let rightDragActive = false
let rightDragStartX = 0
let rightDragStartY = 0

/** 宿主（应用主渲染进程）关心的应用内快捷键：面板开合等，键位由宿主决定。 */
const HOST_SHORTCUT_KEYS = new Set(['b'])

function sendToHost(event: MouseEvent): void {
  const message: PreviewMouseGestureMessage = {
    type: 'preview:mouse-gesture',
    eventType: event.type as PreviewMouseGestureMessage['eventType'],
    clientX: event.clientX,
    clientY: event.clientY,
    button: event.button,
    buttons: event.buttons,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
  }
  ipcRenderer.sendToHost('preview:mouse-gesture', message)
}

window.addEventListener(
  'mousedown',
  (event) => {
    // Left clicks are forwarded so the host can run its outside-close logic
    // (context menu cards, popovers) while a preview is focused.
    if (event.button === 2) {
      rightDragActive = false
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
    if ((event.buttons & 2) === 0) return
    if (!rightDragActive && Math.hypot(event.clientX - rightDragStartX, event.clientY - rightDragStartY) >= 8) rightDragActive = true
    sendToHost(event)
  },
  true,
)

window.addEventListener(
  'mouseup',
  (event) => {
    if (event.button === 2) sendToHost(event)
  },
  true,
)

window.addEventListener(
  'contextmenu',
  (event) => {
    if (rightDragActive) event.preventDefault()
    sendToHost(event)
    rightDragActive = false
  },
  true,
)

// 访客页面拥有键盘焦点时，宿主 renderer 收不到 keydown：把应用级键位
// （Ctrl/Cmd+B 开合浏览器面板）转发给宿主，用户在页面里也能收起面板。
window.addEventListener(
  'keydown',
  (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    if (!HOST_SHORTCUT_KEYS.has(event.key.toLowerCase())) return
    ipcRenderer.sendToHost('preview:host-shortcut', {
      type: 'preview:host-shortcut',
      key: event.key.toLowerCase(),
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    })
  },
  true,
)
