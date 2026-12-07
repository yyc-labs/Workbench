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
export function dispatchPreviewMouseGesture(message: Partial<PreviewMouseGestureMessage> | null, bounds: DOMRect): void {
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

  const eventInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: bounds.left + message.clientX,
    clientY: bounds.top + message.clientY,
    button: message.button,
    buttons: message.buttons,
    ctrlKey: Boolean(message.ctrlKey),
    metaKey: Boolean(message.metaKey),
    shiftKey: Boolean(message.shiftKey),
    altKey: Boolean(message.altKey),
  }

  // A plain left click inside a guest becomes a host `pointerdown` so that
  // outside-close listeners (context menu cards, popovers) react to it; the
  // right-button sequence keeps its original types for the gesture navigator.
  document.dispatchEvent(message.eventType === 'mousedown' && message.button === 0 ? new PointerEvent('pointerdown', eventInit) : new MouseEvent(message.eventType, eventInit))
}
