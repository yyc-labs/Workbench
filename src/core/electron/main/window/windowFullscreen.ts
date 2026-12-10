import type { BrowserWindow } from 'electron'
import type { WindowFullscreenStateEvent } from '../../../shared/electronApi'
import { IPC } from '../ipc'

/**
 * 窗口级系统全屏：内置浏览器面板的「全屏查看」与顶层卡片窗共用这一份能力。
 *
 * 为什么是窗口全屏而不是面板自己铺满：面板是宿主窗口里的一层 DOM + 一块原生
 * WebContentsView，只有窗口进系统全屏（连任务栏一起盖住）才算真的「全屏看网页」。
 * 面板的头部/工具栏仍留在窗口里，所以全屏时切标签、改地址照常可用。
 *
 * 状态所有权：renderer 只表达意图（setWindowFullscreen），真实状态一律以窗口事件
 * 为准 —— `enter/leave-full-screen` 推回同一个窗口的渲染层，避免两边各记一份而错位
 * （macOS 的 setFullScreen 是异步的，直接相信返回值会拿到刚切换前的状态）。
 */

export function bridgeWindowFullscreen(win: BrowserWindow): void {
  const send = (isFullscreen: boolean) => {
    if (win.isDestroyed()) return
    win.webContents.send(IPC.WINDOW_FULLSCREEN_STATE, { isFullscreen } satisfies WindowFullscreenStateEvent)
  }
  win.on('enter-full-screen', () => send(true))
  win.on('leave-full-screen', () => send(false))
}

export function isWindowFullscreen(win: BrowserWindow): boolean {
  return !win.isDestroyed() && win.isFullScreen()
}

/** 幂等设置：已经是目标状态时不重复调用，避免 macOS 上反复进出动画。 */
export function setWindowFullscreen(win: BrowserWindow, next: boolean): boolean {
  if (win.isDestroyed()) return false
  if (win.isFullScreen() !== next) win.setFullScreen(next)
  return win.isFullScreen()
}

export function toggleWindowFullscreen(win: BrowserWindow): boolean {
  return setWindowFullscreen(win, !win.isFullScreen())
}
