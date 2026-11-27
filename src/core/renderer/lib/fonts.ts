// 等宽字体栈统一定义。
// 修改时需同步 src/core/renderer/styles/parts/theme.css 中的 --font-mono token。
// 采用 VS Code 同款默认栈：同为 Chromium 渲染，中文 fallback 行为与 VS Code 一致，
// 中英混排的 ASCII 字符画可保持对齐。
//
// 仅供「拿不到 CSS 变量」的地方使用：Monaco 与 xterm 会用这个字符串做 canvas 字体度量，
// `var(--font-mono)` 在 ctx.font 里解析不出来。普通 DOM 排版一律写 `font-family: var(--font-mono)`。
export const MONO_FONT_STACK = "Consolas, 'Courier New', monospace"
