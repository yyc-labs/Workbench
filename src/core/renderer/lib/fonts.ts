// 等宽字体栈统一定义。
// 修改时需同步 src/core/renderer/styles/parts/theme.css 中的 --font-mono token。
// 采用 VS Code 同款默认栈：同为 Chromium 渲染，中文 fallback 行为与 VS Code 一致，
// 中英混排的 ASCII 字符画可保持对齐。
//
// 仅供「拿不到 CSS 变量」的地方使用：Monaco 与 xterm 会用这个字符串做 canvas 字体度量，
// `var(--font-mono)` 在 ctx.font 里解析不出来。普通 DOM 排版一律写 `font-family: var(--font-mono)`。
export const MONO_FONT_STACK = "Consolas, 'Courier New', monospace"

/**
 * 终端专用等宽字体栈：仅 Terminal 使用，不碰全局 --font-mono（被编辑器/文件树/Markdown 等共用）。
 *
 * ASCII 首选必须与 MONO_FONT_STACK 一致（Consolas），否则 terminalViewportSize 的 canvas 度量
 * measureText('W') 与兜底单元格尺寸会漂移，导致 pty 启动预测列数与 FitAddon 差列、重新引入 CJK 错位。
 * 其后追加 CJK / 全角回退，修复 box drawing 与中文混排时缺字落到非等宽字体造成的宽度错配。
 * Nerd Font 不写入默认栈（patched box-drawing 常带间隙，反加重错位）；如确需 Powerline 图标，
 * 可在 Microsoft YaHei 之后追加 'JetBrainsMono Nerd Font' 并同步实测单元格度量。
 */
export const TERMINAL_FONT_STACK = "Consolas, 'Courier New', 'Noto Sans Mono CJK SC', 'Sarasa Mono SC', 'Microsoft YaHei', monospace"
