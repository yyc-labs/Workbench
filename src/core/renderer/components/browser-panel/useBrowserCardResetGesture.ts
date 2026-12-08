import { useEffect } from 'react'
import { resolveBrowserCardResetGesture } from '../../lib/browserCardResetGesture'

/**
 * 顶层卡片窗的复位手势：右键按住向下拖，松开即回位。
 *
 * 网页区域的鼠标序列到不了宿主 document（原生视图盖在上面），由访客预加载回传；
 * 页头/空态等宿主 DOM 走 window 上的 pointer 事件。两路共用同一份按下点状态。
 */
export function useBrowserCardResetGesture(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    let press: { x: number; y: number } | null = null

    const begin = (x: number, y: number) => {
      press = { x, y }
    }
    const finish = (x: number, y: number) => {
      const start = press
      press = null
      if (start && resolveBrowserCardResetGesture(start, { x, y })) {
        void window.electronAPI.resetBrowserCardPosition().catch(() => undefined)
      }
    }

    const disposeGuest = window.electronAPI.onBrowserPanelGuestGesture(({ message }) => {
      const x = message.screenX ?? message.clientX
      const y = message.screenY ?? message.clientY
      if (message.eventType === 'mousedown' && message.button === 2) begin(x, y)
      else if (message.eventType === 'mouseup' && message.button === 2) finish(x, y)
      else if (message.eventType === 'contextmenu') press = null
    })

    const onPointerDown = (event: PointerEvent) => {
      if (event.button === 2) begin(event.screenX, event.screenY)
    }
    const onPointerUp = (event: PointerEvent) => {
      if (event.button === 2) finish(event.screenX, event.screenY)
    }
    const onPointerCancel = () => {
      press = null
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)

    return () => {
      disposeGuest()
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
    }
  }, [enabled])
}
