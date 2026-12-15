/**
 * Host Terminal 的 shell 选择与命令行组装（docs/reference/agent-runtime-architecture.md §8.1）。
 *
 * ACP 的 terminal/create 实际有两种写法：command + args，或直接把整行命令塞进 command。
 * 两种都按「一行 shell 命令」执行，避免把 `ls -la` 当成可执行文件名：
 * - WSL 项目：wsl.exe -d <distro> -e bash -lc
 * - Windows 原生：Git Bash（Agent 发出的 POSIX 命令才能直接跑）
 * - 其它平台：sh -c
 */
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { wslBridge } from '../../wsl-bridge'
import { HostServiceError } from './filesystem'

export const GIT_BASH_REQUIRED_MESSAGE = 'Git Bash (bash.exe) is required to run Agent terminal commands on Windows, but Git for Windows was not found. Install Git for Windows or add git.exe to PATH.'

export interface TerminalShellTarget {
  kind: 'windows' | 'wsl'
  distro?: string
}

export interface TerminalLaunchInput {
  command: string
  args: readonly string[]
  cwd: string
  target: TerminalShellTarget
  /**
   * WSL 进程组 token：提供时用 `setsid` 建立独立会话，并把 bash 的 pgid 写到
   * 发行版内临时文件，kill 时按 pgid 整组回收（D5）。token 只允许安全字符。
   */
  processGroupToken?: string
}

export interface TerminalLaunch {
  command: string
  args: string[]
  /** 覆盖 spawn cwd；WSL 分支在命令里 cd，不再依赖 Windows cwd。 */
  cwd?: string
  env?: Record<string, string>
}

export interface TerminalShellDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
}

export function quoteShellArgument(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** 有 args 时逐项引用；没有 args 时把 command 原样当命令行，保留管道与重定向。 */
export function composeShellCommandLine(command: string, args: readonly string[]): string {
  const trimmed = command.trim()
  if (!args.length) return trimmed
  return [trimmed, ...args].map(quoteShellArgument).join(' ')
}

function findExecutableOnPath(name: string, env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | null {
  const pathValue = env.PATH ?? env.Path ?? ''
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
  for (const directory of pathValue.split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`)
      if (exists(candidate)) return candidate
    }
  }
  return null
}

/** git.exe 可能位于 <root>/cmd、<root>/bin 或 <root>/mingw64/bin：向上找 bin/bash.exe。 */
function gitBashCandidates(gitExe: string): string[] {
  const candidates: string[] = []
  let directory = dirname(gitExe)
  for (let depth = 0; depth < 4; depth += 1) {
    candidates.push(join(directory, 'bin', 'bash.exe'), join(directory, 'usr', 'bin', 'bash.exe'))
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return candidates
}

let cachedGitBashPath: string | null | undefined

export function resolveGitBashPath(deps: TerminalShellDeps = {}): string | null {
  const env = deps.env ?? process.env
  const exists = deps.exists ?? existsSync
  const injected = deps.exists !== undefined
  if (!injected && cachedGitBashPath !== undefined) return cachedGitBashPath

  const candidates: string[] = []
  const gitExe = findExecutableOnPath('git', env, exists)
  if (gitExe) candidates.push(...gitBashCandidates(gitExe))
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs') : undefined]) {
    if (root) candidates.push(join(root, 'Git', 'bin', 'bash.exe'), join(root, 'Git', 'usr', 'bin', 'bash.exe'))
  }

  const found = candidates.find((candidate) => exists(candidate)) ?? null
  if (!injected) cachedGitBashPath = found
  return found
}

const PROCESS_GROUP_TOKEN = /^[A-Za-z0-9_-]{1,128}$/

/** 发行版内记录进程组 pgid 的临时文件；token 不合法直接拒绝，避免拼进 shell 被注入。 */
export function wslProcessGroupPidFile(token: string): string {
  if (!PROCESS_GROUP_TOKEN.test(token)) throw new HostServiceError('invalid', `Invalid process group token: ${token}`)
  return `/tmp/yc-agent-term-${token}.pid`
}

/** WSL kill：按记录的 pgid 向进程组发 TERM（负 pid），随后清理临时文件。 */
export function buildWslProcessGroupKillArgs(distro: string, token: string): string[] {
  const pidFile = wslProcessGroupPidFile(token)
  const quoted = quoteShellArgument(pidFile)
  const script = `pid=$(cat ${quoted} 2>/dev/null); if [ -n "$pid" ]; then kill -TERM -"$pid" 2>/dev/null || true; fi; rm -f ${quoted}`
  return ['-d', distro, '-e', 'bash', '-lc', script]
}

export function resolveTerminalLaunch(input: TerminalLaunchInput, deps: TerminalShellDeps = {}): TerminalLaunch {
  const platform = deps.platform ?? process.platform
  const commandLine = composeShellCommandLine(input.command, input.args)

  if (platform !== 'win32') {
    return { command: 'sh', args: ['-c', commandLine], cwd: input.cwd }
  }

  if (input.target.kind === 'wsl') {
    const distro = input.target.distro?.trim()
    if (!distro) throw new HostServiceError('invalid', 'WSL terminal requires a distro')
    const wslCwd = wslBridge.toWslPath(input.cwd)
    const cd = `cd ${quoteShellArgument(wslCwd)}`
    if (input.processGroupToken) {
      // setsid 让 bash 成为新会话首进程：bash pid == pgid，写盘后 kill 按负 pid 整组回收。
      const pidFile = wslProcessGroupPidFile(input.processGroupToken)
      const script = `${cd} && echo $$ > ${quoteShellArgument(pidFile)} && ${commandLine}`
      return { command: 'wsl.exe', args: ['-d', distro, '-e', 'setsid', 'bash', '-lc', script], env: { WSL_UTF8: '1' } }
    }
    return {
      command: 'wsl.exe',
      args: ['-d', distro, '-e', 'bash', '-lc', `${cd} && ${commandLine}`],
      env: { WSL_UTF8: '1' },
    }
  }

  const bash = resolveGitBashPath(deps)
  if (!bash) throw new HostServiceError('io', GIT_BASH_REQUIRED_MESSAGE)
  return { command: bash, args: ['-lc', commandLine], cwd: input.cwd }
}
