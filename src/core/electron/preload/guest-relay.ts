import { contextBridge, ipcRenderer } from 'electron'
import { installGuestGestureRelay } from '../../shared/guestGestureRelay'

/**
 * 访客页统一预加载：HTML 预览 webview 与内置浏览器 WebContentsView 共用。
 *
 * sandbox 预加载只能用有限的改版 require，不能加载被构建拆分的共享 chunk，
 * 所以两种通道必须打进同一个入口文件，而不是各自再包一层薄壳。
 *
 * - WebContentsView 与受管 `<webview>`（内置浏览器）：带 `--wb-browser-tab-id` 参数，
 *   鼠标/快捷键/标注等经主进程按 tabId 归属转交宿主；
 * - webview（HTML 预览）：无该参数，走 sendToHost 回传宿主 webview。
 * 不向页面暴露任何 Electron API。
 */

const tabArgument = (Array.isArray(process.argv) ? process.argv : []).find((argument) => argument.startsWith('--wb-browser-tab-id='))
const browserTabId = tabArgument ? tabArgument.slice('--wb-browser-tab-id='.length) : ''

// 对齐 Orca：在主 frame 的 document_start 阶段拦住站点脚本的 window.close()。
// WebContentsView 的原生 close() 会销毁 webContents（CDP target 消失、标签永久白屏且刷新失效）；
// 必须在页面脚本执行前安装，dom-ready 才注入已经太晚。
if (process.isMainFrame) {
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const close = (): void => undefined
        try {
          Object.defineProperty(window, 'close', {
            configurable: false,
            enumerable: false,
            writable: true,
            value: close,
          })
        } catch {
          try {
            window.close = close
          } catch {
            // 页面已冻结全局对象时忽略。
          }
        }
      },
    })
  } catch {
    // 旧运行时不支持 executeInMainWorld：保留原生行为，由主进程的死视图重建兜底。
  }
}
if (browserTabId) {
  installGuestGestureRelay({
    sendMouse: (message) => ipcRenderer.send('browser-panel:guest-gesture', { type: 'browser-panel:mouse-gesture', ...message }),
    sendShortcut: (message) => ipcRenderer.send('browser-panel:guest-shortcut', { type: 'browser-panel:host-shortcut', ...message }),
    sendZoom: (message) => ipcRenderer.send('browser-panel:guest-zoom', { type: 'browser-panel:guest-zoom', ...message }),
  })
  try {
    contextBridge.exposeInMainWorld('__wbBrowserTabId', browserTabId)
  } catch {
    // 页面已自行占用该键时忽略：映射校验会在主进程侧兜底拒绝。
  }
  // 网页标注浮层（主进程注入的页面脚本）→ 主进程的唯一出口：
  // 只暴露「上报一条新标注」「改已有标注的备注」和「用户退出」，不暴露任何通用 IPC。
  try {
    contextBridge.exposeInMainWorld('__wbBrowserAnnotation', {
      submit: (payload: unknown) => {
        ipcRenderer.send('browser-panel:annotation-submit', payload)
      },
      // 编号气泡里改备注：只允许改已有标注的文案，不新建、不删。
      update: (payload: unknown) => {
        ipcRenderer.send('browser-panel:annotation-update', payload)
      },
      cancel: () => {
        ipcRenderer.send('browser-panel:annotation-cancel', {})
      },
    })
  } catch {
    // 页面占用同名键时放弃：标注功能不可用，浏览与手势不受影响。
  }
  // 页内右键卡片（主进程注入的页面脚本）→ 主进程的唯一出口：只回传复制/粘贴动作，
  // 剪贴板读写由主进程对受管 webContents 执行，不向页面暴露任何通用 IPC。
  try {
    contextBridge.exposeInMainWorld('__wbBrowserContextMenu', {
      action: (kind: 'copy' | 'paste') => {
        ipcRenderer.send('browser-panel:context-menu-action', { kind })
      },
    })
  } catch {
    // 页面占用同名键时放弃：右键卡片不可用，浏览与手势不受影响。
  }
} else {
  installGuestGestureRelay({
    sendMouse: (message) => ipcRenderer.sendToHost('preview:mouse-gesture', { type: 'preview:mouse-gesture', ...message }),
    sendShortcut: (message) => ipcRenderer.sendToHost('preview:host-shortcut', { type: 'preview:host-shortcut', ...message }),
    sendZoom: (message) => ipcRenderer.sendToHost('preview:host-zoom', message),
    relayWheelZoom: true,
  })
}
