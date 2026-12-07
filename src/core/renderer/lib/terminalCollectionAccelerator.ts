export interface TerminalCollectionShortcutInput {
  /** 按键主键（宿主 keydown 给原样 key，访客面回传小写）。 */
  key: string
  /** 物理键位：反引号在不同键盘布局下 key 不同，用 code 兜底。 */
  code?: string
  shiftKey?: boolean
}

/**
 * 终端集合面板加速键匹配（`CommandOrControl+J` / `CommandOrControl+Shift+J` / `CommandOrControl+`` ` ``）。
 *
 * 两条入口共用：宿主文档的 `keydown`，以及访客面（HTML 预览 webview / PDF iframe /
 * 内置浏览器面板 webview）回传的 `app:host-shortcut`——后者只带 key/code/shift，
 * 所以主修饰键由调用方保证，这里只判键位与 Shift。
 */
export function matchesTerminalCollectionAccelerator(accelerator: string, input: TerminalCollectionShortcutInput): boolean {
  const wantsShift = accelerator === 'CommandOrControl+Shift+J'
  // Ctrl+J / Ctrl+` 不响应带 Shift 的按下，避免与 Ctrl+Shift+J 语义混淆。
  if (wantsShift !== Boolean(input.shiftKey)) return false
  if (accelerator === 'CommandOrControl+`') return input.code === 'Backquote' || input.key === '`'
  return input.key.toLowerCase() === 'j'
}
