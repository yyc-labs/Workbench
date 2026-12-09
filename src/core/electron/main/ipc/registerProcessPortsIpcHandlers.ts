import { ipcMain } from 'electron'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerProcessPortsIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.PROCESS_PORTS_LIST, () => {
    return deps.processPortService.listProcessPorts()
  })

  // 只在有窗口订阅时后台扫描；变化才推送，没有订阅者时完全停表。
  const watchingSenders = new Set<number>()
  ipcMain.on(IPC.PROCESS_PORTS_WATCH, (event, watching: unknown) => {
    const sender = event.sender
    if (sender.isDestroyed()) return
    if (watching === false) {
      if (watchingSenders.delete(sender.id)) deps.processPortService.stopWatching()
      return
    }
    if (watchingSenders.has(sender.id)) return
    watchingSenders.add(sender.id)
    sender.once('destroyed', () => {
      if (watchingSenders.delete(sender.id)) deps.processPortService.stopWatching()
    })
    deps.processPortService.startWatching()
  })
}
