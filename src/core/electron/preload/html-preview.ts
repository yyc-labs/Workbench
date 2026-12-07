import { ipcRenderer } from 'electron'

type PreviewMouseGestureMessage = {
  type: 'preview:mouse-gesture'
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  clientX: number
  clientY: number
  // 屏幕坐标：与 webview 自身位置无关。宿主拖动悬浮面板时只能用这组算增量，
  // 访客坐标会随面板一起位移，拿来推面板会自激抖动。
  screenX: number
  screenY: number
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
// Ctrl/Cmd + 右键是宿主的拖拽手势（悬浮浏览器面板靠它移动）：页面自己的右键菜单
// 会在按住时跳出来跟手势抢鼠标，所以这轮按键按下时就直接吃掉它。
let ctrlRightPress = false

/** 宿主（应用主渲染进程）关心的应用内快捷键：浏览器面板 / 终端集合面板开合。 */
const HOST_SHORTCUT_KEYS = new Set(['b', 'j', '`'])

function sendToHost(event: MouseEvent): void {
  const message: PreviewMouseGestureMessage = {
    type: 'preview:mouse-gesture',
    eventType: event.type as PreviewMouseGestureMessage['eventType'],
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
  }
  ipcRenderer.sendToHost('preview:mouse-gesture', message)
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
    if (rightDragActive || ctrlRightPress) event.preventDefault()
    ctrlRightPress = false
    sendToHost(event)
    rightDragActive = false
  },
  true,
)

// 访客页面拥有键盘焦点时，宿主 renderer 收不到 keydown：把应用级键位
// （Ctrl/Cmd+B 开合浏览器面板、Ctrl/Cmd+J / Ctrl/Cmd+` 开合终端集合面板）转发给宿主。
// 只要求主修饰键，Shift/Alt 原样透传——由宿主按用户配置的加速键匹配，
// 所以 Ctrl+Shift+B / Ctrl+Alt+B 变体不会被预加载拦掉。
//
// 用冒泡阶段并在最后检查 defaultPrevented：网页自己已经处理了这个组合键
// （或调了 stopPropagation）就不接管，留给页面继续用。
window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return
  if (!(event.ctrlKey || event.metaKey)) return
  // 反引号的 key 在不同布局下不一样，用物理键位兵底。
  const isBackquote = event.code === 'Backquote'
  if (!isBackquote && !HOST_SHORTCUT_KEYS.has(event.key.toLowerCase())) return
  ipcRenderer.sendToHost('preview:host-shortcut', {
    type: 'preview:host-shortcut',
    key: isBackquote ? '`' : event.key.toLowerCase(),
    code: event.code,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
  })
})
