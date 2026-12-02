import { type ChildProcess, spawn } from 'node:child_process'
import { isWslUncPath } from '../host-path'
import { buildWindowsPwshLaunch, WINDOWS_PWSH_REQUIRED_MESSAGE } from '../shell/windows-shell'
import { wslBridge } from '../wsl-bridge'

const MAX_OUTPUT_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_SEC = 120

export interface RunCommandInput {
  projectPath: string
  command: string
  cwdAbsolute: string
  timeoutSec: number
  signal: AbortSignal
  wslDistro: string
  preferredShell?: string
}

export interface RunCommandResult {
  exitCode: number | null
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  cancelled: boolean
  durationMs: number
}

export function wslDistroFromPath(pathValue: string): string | null {
  const match = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]+([^\\/]+)/i.exec(pathValue)
  return match?.[1] ?? null
}

/** Project path → shell target; shared by the one-shot runner and the shell pool. */
export function resolveProjectShellTarget(projectPath: string, wslDistro: string): { useWsl: boolean; distro: string } {
  const fromPath = wslDistroFromPath(projectPath)
  const useWsl = Boolean(fromPath) || (process.platform === 'win32' && projectPath.startsWith('/'))
  return { useWsl, distro: fromPath ?? wslDistro }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // already exited
  }
}

export function runProjectCommand(input: RunCommandInput): Promise<RunCommandResult> {
  const timeoutMs = Math.min(300, Math.max(5, Math.trunc(input.timeoutSec || DEFAULT_TIMEOUT_SEC))) * 1000
  const startedAt = Date.now()
  const { useWsl, distro: wslDistro } = resolveProjectShellTarget(input.projectPath, input.wslDistro)
  const command = input.command.trim()

  return new Promise<RunCommandResult>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let cancelled = false
    let settled = false

    const append = (current: string, chunk: Buffer): string => {
      if (Buffer.byteLength(current, 'utf8') >= MAX_OUTPUT_BYTES) {
        truncated = true
        return current
      }
      const next = current + chunk.toString('utf8')
      if (Buffer.byteLength(next, 'utf8') > MAX_OUTPUT_BYTES) {
        truncated = true
        return next.slice(0, MAX_OUTPUT_BYTES)
      }
      return next
    }

    let child: ChildProcess
    try {
      if (useWsl) {
        const wslCwd = wslBridge.toWslPath(input.cwdAbsolute)
        child = spawn('wsl.exe', ['-d', wslDistro, '-e', 'bash', '-lc', `cd ${shellQuote(wslCwd)} && ${command}`], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        })
      } else {
        // Windows 原生项目固定 pwsh 7：与主系统终端设置解耦，也避免静默退回 PS5.1/cmd 造成语法与行为冲突。
        const launch = buildWindowsPwshLaunch(command)
        if (!launch) {
          reject(new Error(WINDOWS_PWSH_REQUIRED_MESSAGE))
          return
        }
        child = spawn(launch.shell.command, launch.args, {
          cwd: input.cwdAbsolute,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env },
        })
      }
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }

    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal.removeEventListener('abort', onAbort)
      resolve({
        exitCode,
        stdout,
        stderr,
        truncated,
        timedOut,
        cancelled,
        durationMs: Date.now() - startedAt,
      })
    }

    const onAbort = () => {
      cancelled = true
      killProcessTree(child)
    }
    if (input.signal.aborted) onAbort()
    else input.signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = append(stdout, chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = append(stderr, chunk)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      input.signal.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => finish(code))
  })
}
