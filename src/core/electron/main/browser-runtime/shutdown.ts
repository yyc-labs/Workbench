import { app, powerMonitor } from 'electron'
import type { BrowserRuntimeHost } from './host'

/**
 * 运行时宿主的退出与休眠恢复钩子：系统恢复后校验宿主位置/可见性（被系统移动或隐藏时纠正）。
 * 真正退出时的 Run/等待/脚本取消由各服务按顺序收尾，这里只负责宿主窗口。
 * powerMonitor 只能在 app ready 后使用，而服务在启动早期装配，因此监听延后注册。
 */
export function createBrowserRuntimeShutdown(host: BrowserRuntimeHost) {
  let listening = false
  const onResume = (): void => {
    host.recover()
  }
  function ensureListening(): void {
    if (listening) return
    listening = true
    powerMonitor.on('resume', onResume)
  }
  void app.whenReady().then(ensureListening)

  return {
    recover: () => host.recover(),
    dispose() {
      if (!listening) return
      listening = false
      powerMonitor.removeListener('resume', onResume)
    },
    shutdown() {
      this.dispose()
      host.shutdown()
    },
  }
}

export type BrowserRuntimeShutdown = ReturnType<typeof createBrowserRuntimeShutdown>
