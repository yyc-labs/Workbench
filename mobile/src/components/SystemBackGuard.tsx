import { App as CapacitorApp } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import { useEffect, useState } from 'react'
import { dismissTopBackOverlay } from '../lib/backOverlays'
import { isNativeRuntime } from '../native/workbenchNetwork'

const EXIT_HINT_MS = 2000

function inAppHistoryDepth(): number {
  const idx = (window.history.state as { idx?: number } | null)?.idx
  return typeof idx === 'number' ? idx : 0
}

export function SystemBackGuard() {
  const [exitHintVisible, setExitHintVisible] = useState(false)

  useEffect(() => {
    if (!isNativeRuntime()) return
    let disposed = false
    let handle: PluginListenerHandle | null = null
    let lastBackAt = 0
    let hintTimer: number | null = null

    void CapacitorApp.addListener('backButton', () => {
      if (dismissTopBackOverlay()) return
      if (inAppHistoryDepth() > 0) {
        window.history.back()
        return
      }
      const now = Date.now()
      if (now - lastBackAt < EXIT_HINT_MS) {
        void CapacitorApp.exitApp()
        return
      }
      lastBackAt = now
      setExitHintVisible(true)
      if (hintTimer !== null) window.clearTimeout(hintTimer)
      hintTimer = window.setTimeout(() => {
        hintTimer = null
        setExitHintVisible(false)
      }, EXIT_HINT_MS)
    })
      .then((added) => {
        if (disposed) void added.remove()
        else handle = added
      })
      .catch(() => undefined)

    return () => {
      disposed = true
      if (hintTimer !== null) window.clearTimeout(hintTimer)
      if (handle) void handle.remove()
    }
  }, [])

  if (!exitHintVisible) return null
  return (
    <div className="toast" role="status">
      再按一次退出应用
    </div>
  )
}
