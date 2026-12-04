import { app } from 'electron'

/**
 * renderer / utility 进程的 V8 堆上限。
 *
 * monaco、textmate grammars、mermaid + elkjs、pdfjs、xterm、milkdown 全在 renderer，
 * 默认堆上限会一路顶到 4GB，进程常驻也就跟着上去了。这里给一个够用但更克制的水位：
 * 正常工作量远低于此，超过它说明确实该回收（隐藏窗口/关闭预览）。
 */
const RENDERER_MAX_OLD_SPACE_MB = 1024
/** 年轻代 semi-space：调小直接降低 V8 常驻，代价是略多几次 minor GC。 */
const SEMI_SPACE_MB = 16

/**
 * 必须在任何 BrowserWindow 创建之前调用：`js-flags` 只对之后启动的进程生效。
 * 用户/调试显式指定了 `--js-flags` 时不覆盖，避免踩掉 `--inspect` 等参数。
 *
 * 主进程自身的堆上限由启动命令行决定（V8 在进程启动时就固定了），
 * 需要时按 `electron --max-old-space-size=1024 .` 的方式传，代码里改不掉。
 */
export function applyRendererV8HeapLimits(): void {
  if (app.commandLine.hasSwitch('js-flags')) return
  const flags = [`--max-old-space-size=${RENDERER_MAX_OLD_SPACE_MB}`, `--max-semi-space-size=${SEMI_SPACE_MB}`]
  app.commandLine.appendSwitch('js-flags', flags.join(' '))
}
