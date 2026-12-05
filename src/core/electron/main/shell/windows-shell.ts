import { spawnSync } from 'child_process'
import { detectSystemTool, hasSystemTool } from '../system-tools/system-tool-resolver'

export type WindowsShellKind = 'pwsh' | 'powershell' | 'cmd'
export type WindowsPowerShellKind = Exclude<WindowsShellKind, 'cmd'>

type WindowsShellAvailabilityResolver = (kind: WindowsShellKind) => boolean

export type ResolvedWindowsTerminalShell = {
  kind: WindowsShellKind
  command: string
}

export type ResolvedWindowsPowerShell = {
  kind: WindowsPowerShellKind
  command: string
}

export type WindowsTerminalShellLaunch =
  | {
      shell: ResolvedWindowsTerminalShell
      args: string[]
    }
  | {
      shell?: undefined
      args: string[]
    }

const WINDOWS_SHELL_COMMANDS: Record<WindowsShellKind, string> = {
  pwsh: 'pwsh.exe',
  powershell: 'powershell.exe',
  cmd: 'cmd.exe',
}

const terminalResolutionCache = new Map<WindowsShellKind, ResolvedWindowsTerminalShell>()
const automationResolutionCache = new Map<WindowsShellKind, ResolvedWindowsTerminalShell>()
const powerShellResolutionCache = new Map<WindowsPowerShellKind, ResolvedWindowsPowerShell>()
const availabilityCache = new Map<WindowsShellKind, boolean>()

function normalizeWindowsShellPreference(shell?: string): WindowsShellKind {
  if (shell === 'cmd') return 'cmd'
  if (shell === 'powershell') return 'powershell'
  return 'pwsh'
}

function normalizeWindowsPowerShellPreference(shell?: string): WindowsPowerShellKind {
  return shell === 'powershell' ? 'powershell' : 'pwsh'
}

// Automation launches (run tasks / project run) default to PowerShell, not
// cmd: the process is spawned with the whole command line as a single argv,
// and the argv→commandline reassembly escapes embedded quotes to \" — cmd and
// .cmd batch files do not honor that escaping, so quoted args (e.g.
// mvn "-Dfoo=a b c") shatter at whitespace. PowerShell preserves them.
function normalizeWindowsAutomationShellPreference(shell?: string): WindowsShellKind {
  if (shell === 'powershell') return 'powershell'
  if (shell === 'cmd') return 'cmd'
  return 'pwsh'
}

function buildTerminalResolutionOrder(preferred: WindowsShellKind): WindowsShellKind[] {
  switch (preferred) {
    case 'cmd':
      return ['cmd', 'pwsh', 'powershell']
    case 'powershell':
      return ['powershell', 'pwsh', 'cmd']
    default:
      return ['pwsh', 'powershell', 'cmd']
  }
}

function buildPowerShellResolutionOrder(preferred: WindowsPowerShellKind): WindowsPowerShellKind[] {
  return preferred === 'powershell' ? ['powershell', 'pwsh'] : ['pwsh', 'powershell']
}

function buildAutomationResolutionOrder(preferred: WindowsShellKind): WindowsShellKind[] {
  switch (preferred) {
    case 'powershell':
      return ['powershell', 'pwsh', 'cmd']
    case 'pwsh':
      return ['pwsh', 'powershell', 'cmd']
    default:
      return ['cmd', 'pwsh', 'powershell']
  }
}

// pwsh 的路径解析统一由 system-tool-resolver 负责（配置 → PATH → 常见安装位置）。

/** 解析某类 shell 实际要执行的命令：pwsh 命中真实路径时用它，否则回退可执行名。 */
function shellCommandFor(kind: WindowsShellKind, availability: WindowsShellAvailabilityResolver): string {
  if (kind !== 'pwsh') return WINDOWS_SHELL_COMMANDS[kind]
  // 调用方自定义了可用性判定（测试 / 诊断）时保持旧口径，不触发真实探测。
  if (availability !== probeWindowsShellAvailability) return WINDOWS_SHELL_COMMANDS.pwsh
  return detectSystemTool('pwsh').command
}

function resetWindowsShellCaches(): void {
  availabilityCache.clear()
  terminalResolutionCache.clear()
  powerShellResolutionCache.clear()
  automationResolutionCache.clear()
}

function probeWindowsShellAvailability(kind: WindowsShellKind): boolean {
  // pwsh 走「配置 → PATH → 常见安装位置」三级探测，不再只依赖注册环境变量。
  if (kind === 'pwsh') return hasSystemTool('pwsh')

  const cached = availabilityCache.get(kind)
  if (typeof cached === 'boolean') return cached

  const result = spawnSync(WINDOWS_SHELL_COMMANDS[kind], kind === 'cmd' ? ['/d', '/c', 'exit 0'] : ['-NoLogo', '-NoProfile', '-Command', 'exit 0'], {
    windowsHide: true,
    stdio: 'ignore',
    timeout: 3000,
  })
  const available = !result.error && result.status === 0
  availabilityCache.set(kind, available)
  return available
}

function resolveTerminalShellWith(preferredShell: string | undefined, availability: WindowsShellAvailabilityResolver): ResolvedWindowsTerminalShell {
  const preferred = normalizeWindowsShellPreference(preferredShell)
  for (const kind of buildTerminalResolutionOrder(preferred)) {
    if (availability(kind)) {
      return {
        kind,
        command: shellCommandFor(kind, availability),
      }
    }
  }

  return {
    kind: 'cmd',
    command: WINDOWS_SHELL_COMMANDS.cmd,
  }
}

function resolvePowerShellWith(preferredShell: string | undefined, availability: WindowsShellAvailabilityResolver): ResolvedWindowsPowerShell {
  const preferred = normalizeWindowsPowerShellPreference(preferredShell)
  for (const kind of buildPowerShellResolutionOrder(preferred)) {
    if (availability(kind)) {
      return {
        kind,
        command: shellCommandFor(kind, availability),
      }
    }
  }

  return {
    kind: 'powershell',
    command: WINDOWS_SHELL_COMMANDS.powershell,
  }
}

function resolveAutomationShellWith(preferredShell: string | undefined, availability: WindowsShellAvailabilityResolver): ResolvedWindowsTerminalShell {
  const preferred = normalizeWindowsAutomationShellPreference(preferredShell)
  for (const kind of buildAutomationResolutionOrder(preferred)) {
    if (availability(kind)) {
      return {
        kind,
        command: shellCommandFor(kind, availability),
      }
    }
  }

  return {
    kind: 'cmd',
    command: WINDOWS_SHELL_COMMANDS.cmd,
  }
}

export function preferredWindowsShellForDiagnostics(shell?: string): WindowsShellKind {
  if (shell === 'cmd') return 'cmd'
  if (shell === 'powershell') return 'powershell'
  return 'pwsh'
}

export function resolveWindowsTerminalShell(preferredShell?: string, availability?: WindowsShellAvailabilityResolver): ResolvedWindowsTerminalShell {
  if (availability) {
    return resolveTerminalShellWith(preferredShell, availability)
  }

  const preferred = normalizeWindowsShellPreference(preferredShell)
  const cached = terminalResolutionCache.get(preferred)
  if (cached) return cached

  const resolved = resolveTerminalShellWith(preferredShell, probeWindowsShellAvailability)
  terminalResolutionCache.set(preferred, resolved)
  return resolved
}

export function resolveWindowsPowerShell(preferredShell?: string, availability?: WindowsShellAvailabilityResolver): ResolvedWindowsPowerShell {
  if (availability) {
    return resolvePowerShellWith(preferredShell, availability)
  }

  const preferred = normalizeWindowsPowerShellPreference(preferredShell)
  const cached = powerShellResolutionCache.get(preferred)
  if (cached) return cached

  const resolved = resolvePowerShellWith(preferredShell, probeWindowsShellAvailability)
  powerShellResolutionCache.set(preferred, resolved)
  return resolved
}

export function resolveWindowsAutomationShell(preferredShell?: string, availability?: WindowsShellAvailabilityResolver): ResolvedWindowsTerminalShell {
  if (availability) {
    return resolveAutomationShellWith(preferredShell, availability)
  }

  const preferred = normalizeWindowsAutomationShellPreference(preferredShell)
  const cached = automationResolutionCache.get(preferred)
  if (cached) return cached

  const resolved = resolveAutomationShellWith(preferredShell, probeWindowsShellAvailability)
  automationResolutionCache.set(preferred, resolved)
  return resolved
}

/** 浮动终端交互 shell 命令解析：Windows 复用终端 shell 探测链路；WSL 在 pty 内固定 `bash -i`。 */
export function resolveInteractiveShellCommand(useWsl: boolean): { command: string; shellKind: string } {
  if (useWsl) {
    return { command: 'bash -i', shellKind: 'bash' }
  }
  const shell = resolveWindowsTerminalShell()
  return { command: shell.command, shellKind: shell.kind }
}

export function buildWindowsTerminalShellLaunch(
  command: string,
  options?: {
    preferredShell?: string
    availability?: WindowsShellAvailabilityResolver
  },
): {
  shell: ResolvedWindowsTerminalShell
  args: string[]
}
export function buildWindowsTerminalShellLaunch(
  command?: undefined,
  options?: {
    preferredShell?: string
    availability?: WindowsShellAvailabilityResolver
  },
): {
  shell?: undefined
  args: string[]
}
export function buildWindowsTerminalShellLaunch(
  command: string | undefined,
  options?: {
    preferredShell?: string
    availability?: WindowsShellAvailabilityResolver
  },
): WindowsTerminalShellLaunch
export function buildWindowsTerminalShellLaunch(
  command?: string,
  options?: {
    preferredShell?: string
    availability?: WindowsShellAvailabilityResolver
  },
): WindowsTerminalShellLaunch {
  const trimmed = command?.trim()

  if (!trimmed) {
    return {
      args: [],
    }
  }

  const shell = resolveWindowsTerminalShell(options?.preferredShell, options?.availability)
  if (shell.kind === 'cmd') {
    return {
      shell,
      args: ['/d', '/k', trimmed],
    }
  }

  return {
    shell,
    args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', trimmed],
  }
}

export function buildWindowsTerminalTabArgs(
  cwd: string,
  command?: string,
  options?: {
    preferredShell?: string
    availability?: WindowsShellAvailabilityResolver
  },
): string[] {
  const launch = buildWindowsTerminalShellLaunch(command, options)
  if (!launch.shell) {
    return ['-d', cwd]
  }

  return ['-d', cwd, launch.shell.command, ...launch.args]
}

export function buildWindowsAutomationShellLaunch(
  command: string,
  options?: {
    preferredShell?: string
    availability?: WindowsShellAvailabilityResolver
  },
): {
  shell: ResolvedWindowsTerminalShell
  args: string[]
} {
  const shell = resolveWindowsAutomationShell(options?.preferredShell, options?.availability)

  if (shell.kind === 'cmd') {
    return {
      shell,
      args: ['/d', '/c', command],
    }
  }

  return {
    shell,
    args: ['-NoLogo', '-NoProfile', '-Command', command],
  }
}

/** 内置 Agent 的命令必须在 pwsh 7 中执行：找不到就报错，绝不退回 PowerShell 5.1 或 cmd。 */
export const WINDOWS_PWSH_REQUIRED_MESSAGE = 'PowerShell 7 (pwsh.exe) is required for Agent commands on Windows, but it was not found in PATH. Install PowerShell 7 or add pwsh.exe to PATH.'

export function resolveWindowsPwshStrict(availability: WindowsShellAvailabilityResolver = probeWindowsShellAvailability): ResolvedWindowsPowerShell | null {
  if (!availability('pwsh')) return null
  return { kind: 'pwsh', command: shellCommandFor('pwsh', availability) }
}

export function buildWindowsPwshLaunch(command: string, availability?: WindowsShellAvailabilityResolver): { shell: ResolvedWindowsPowerShell; args: string[] } | null {
  const shell = resolveWindowsPwshStrict(availability)
  if (!shell) return null
  return { shell, args: ['-NoLogo', '-NoProfile', '-Command', command] }
}
