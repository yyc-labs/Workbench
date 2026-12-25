export type HostShortcutMessage = {
  type: 'preview:host-shortcut'
  /** 小写主键，例如 `b` / `j` / `` ` `` / `f11`。 */
  key: string
  /** 物理键位（如 `Backquote`）：带符号的键在不同键盘布局下 `key` 会变，兜底用 code 判定。 */
  code?: string
  shiftKey?: boolean
  altKey?: boolean
  /** 按住连发的重复按键：壳层据此忽略，避免面板/全屏被反复开关。 */
  repeat?: boolean
}

/** 壳层监听的事件名（详情为 `HostShortcutMessage` 的键位部分）。 */
export const APP_HOST_SHORTCUT_EVENT = 'app:host-shortcut'

/**
 * 访客页面（webview / iframe）拥有自己的事件文档与键盘焦点，宿主 renderer
 * 收不到它们的 `keydown`，应用级快捷键会在这些预览面里失效。
 *
 * 访客把组合键回传后，这里统一派发一次窗口事件，由壳层（AppGlobalEffects）
 * 按用户配置的加速键匹配再决定开合，避免每个访客各写一套开关逻辑。
 * 通道与右键手势一致：webview 走 `ipcRenderer.sendToHost`，iframe 走 `postMessage`。
 */
export function dispatchHostShortcut(message: Partial<HostShortcutMessage> | null): void {
  if (!message || typeof message.key !== 'string' || !message.key) return
  window.dispatchEvent(
    new CustomEvent(APP_HOST_SHORTCUT_EVENT, {
      detail: {
        key: message.key,
        code: typeof message.code === 'string' ? message.code : undefined,
        shiftKey: Boolean(message.shiftKey),
        altKey: Boolean(message.altKey),
        repeat: Boolean(message.repeat),
      },
    }),
  )
}
