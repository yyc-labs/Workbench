import { APP_DISPLAY_NAME } from './appName'

/**
 * PTY 终端能力声明的单一事实源。
 *
 * Agent TUI（Claude Code / CodeBuddy Code 等）会读取 TERM/COLORTERM/TERM_PROGRAM
 * 判断终端能显示多少颜色、是否支持真彩与 OSC 8 超链接。声明为 xterm-color 会让
 * 它们主动降级成 16 色；这里对齐 Orca 的做法，声明 256 色 + truecolor。
 */
export const TERMINAL_TERM_NAME = 'xterm-256color'
export const TERM_PROGRAM_NAME = APP_DISPLAY_NAME
/** 与 package.json 的 version 同步；用于 XTVERSION 应答。 */
export const TERM_VERSION = '1.0.1'

export const TERMINAL_ENV: Readonly<Record<string, string>> = {
  TERM: TERMINAL_TERM_NAME,
  COLORTERM: 'truecolor',
  TERM_PROGRAM: TERM_PROGRAM_NAME,
  FORCE_HYPERLINK: '1',
}

/** 宽松 env：Windows 侧直接传 process.env，值可能为 undefined。 */
export type LooseEnv = Record<string, string | undefined>

/**
 * 基环境 + 终端能力变量。终端变量强制覆盖基环境（尤其 TERM，避免继承到的 dumb/xterm 反客为主）。
 */
export function buildTerminalEnv(base: LooseEnv = {}): LooseEnv {
  return { ...base, ...TERMINAL_ENV }
}

/**
 * WSL 侧的 export 链，供 runner 的 wslEnvPrefix 追加。
 * WSL 内 env 不会自动继承 Windows 侧，必须靠 `bash -lc` 执行的 export 串注入。
 * 单引号按 shell 规则转义（' → '\''）。
 */
export function buildTerminalEnvPrefix(env: Readonly<Record<string, string>> = TERMINAL_ENV): string {
  return `${Object.entries(env)
    .map(([key, value]) => `export ${key}='${value.replace(/'/g, "'\\''")}'`)
    .join(' && ')} && `
}
