export type PreviewMouseGestureMessage = {
  type: 'preview:mouse-gesture'
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  clientX: number
  clientY: number
  /** 屏幕坐标：与访客框自身位置无关，拖动类手势（如悬浮面板）只能用它算增量。 */
  screenX?: number
  screenY?: number
  button: number
  buttons: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/**
 * Guest 页面（webview / iframe）拥有自己的事件文档，右键拖拽不会冒泡到宿主
 * 的 `document`，应用级手势就会在首帧处断掉。访客通过 IPC / postMessage 把原始
 * 鼠标序列回传后，这里按 webview 的视口矩形还原成宿主坐标再派发回 `document`，
 * 让 `useMouseGestureNavigator` / `useSidebarGesture` 能继续识别。
 */
export function dispatchPreviewMouseGesture(message: Partial<PreviewMouseGestureMessage> | null, bounds: DOMRect, zoomFactor = 1): void {
  if (
    !message ||
    message.type !== 'preview:mouse-gesture' ||
    typeof message.eventType !== 'string' ||
    !['mousedown', 'mousemove', 'mouseup', 'contextmenu'].includes(message.eventType) ||
    typeof message.clientX !== 'number' ||
    typeof message.clientY !== 'number' ||
    typeof message.button !== 'number' ||
    typeof message.buttons !== 'number'
  )
    return

  // 访客的 clientX/Y 是访客 CSS 像素；页面缩放后需先乘 zoomFactor 换算回宿主 CSS 像素，
  // 否则右键手势（栏宽拖拽 / 悬浮面板拖动）会随缩放出现位置偏差。
  const scale = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
  const eventInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: bounds.left + message.clientX * scale,
    clientY: bounds.top + message.clientY * scale,
    button: message.button,
    buttons: message.buttons,
    ctrlKey: Boolean(message.ctrlKey),
    metaKey: Boolean(message.metaKey),
    shiftKey: Boolean(message.shiftKey),
    altKey: Boolean(message.altKey),
  }

  // 左键序列（宿主按下后拖进访客的栏宽拖拽）还原成 pointer 事件：
  // 宿主拖拽 hook 监听的是 window 的 pointermove/pointerup，只有 pointerdown
  // 无法跨访客续拖。右键按住的序列始终保留 mouse 类型，交给手势识别器。
  const rightHeld = (message.buttons & 2) !== 0
  let pointerType: 'pointerdown' | 'pointermove' | 'pointerup' | null = null
  if (message.eventType === 'mousedown' && message.button === 0) pointerType = 'pointerdown'
  else if (message.eventType === 'mousemove' && !rightHeld && (message.buttons & 1) !== 0) pointerType = 'pointermove'
  else if (message.eventType === 'mouseup' && !rightHeld && message.button === 0) pointerType = 'pointerup'

  if (pointerType) {
    document.dispatchEvent(new PointerEvent(pointerType, eventInit))
    return
  }

  document.dispatchEvent(new MouseEvent(message.eventType, eventInit))
}
