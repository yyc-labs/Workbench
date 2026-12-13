import type { IDisposable, Terminal } from '@xterm/xterm'
import { TERM_PROGRAM_NAME, TERM_VERSION } from '../../shared/terminalCapabilities'

const ESC = '\x1b'
/** OSC/DCS 的字符串终止符 ST = ESC \ */
const ST = `${ESC}\\`

/**
 * XTVERSION 查询（TUI 发 `CSI > q`，即 `ESC [ > q`）的应答：
 * `DCS > | <program> <version> ST`，即 `ESC P > | Workbench 1.0.1 ESC \`
 *
 * xterm 6.0.0 不应答 XTVERSION（源码 0 命中），部分 CLI 据此判定终端型号；
 * 补上应答可避免它们走保守降级分支。
 *
 * 注意查询与应答的方向不同：查询是 CSI（`ESC [`），应答是 DCS（`ESC P`）。
 */
export function buildXtversionReply(program = TERM_PROGRAM_NAME, version = TERM_VERSION): string {
  return `${ESC}P>|${program} ${version}${ST}`
}

/**
 * 注册终端能力应答 handler。返回可释放的 disposer。
 * send 应复用 Terminal 的 onData → sendInput 回写通道，不另起 IPC。
 *
 * XTVERSION 查询用 `CSI > q`：`>` 属于 prefix（0x3c..0x3f），不是 intermediate
 * （intermediate 只能是 0x20..0x2f）。故用 registerCsiHandler({ prefix: '>', final: 'q' })，
 * 误用 registerDcsHandler({ intermediates: '>' }) 会在运行时抛
 * "intermediate must be in range 0x20 .. 0x2f"。
 *
 * 注意：不注册 OSC 12 / 4 / 10 / 11 等颜色查询 handler——xterm 6.0.0 已内置，
 * 且内置应答色值随 options.theme 实时更新；重复注册会覆盖内置并用旧主题色错误应答。
 */
export function installTerminalCapabilityReplies(term: Terminal, send: (data: string) => void): IDisposable {
  return term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => {
    send(buildXtversionReply())
    return true
  })
}
