import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolveProjectShellTarget } from '../local-agent/command-runner'
import { type ResolvedWindowsPowerShell, resolveWindowsPwshStrict, WINDOWS_PWSH_REQUIRED_MESSAGE } from '../shell/windows-shell'
import { wslBridge } from '../wsl-bridge'

const MAX_OUTPUT_BYTES = 64 * 1024
/** Environment keys restored before every command (cheap guard against `$env:` drift). */
const RESTORED_ENV_KEYS = ['PATH', 'TEMP', 'TMP', 'PSModulePath', 'NODE_OPTIONS', 'VIRTUAL_ENV'] as const
const STDOUT_MARKER_PREFIX = '__AGENT_STDOUT_END__'
const STDERR_MARKER_PREFIX = '__AGENT_STDERR_END__'
/** A shell that never reaches its spawn event must not hang the caller forever. */
const SHELL_START_TIMEOUT_MS = 10_000

export type ShellSlotStatus = 'starting' | 'idle' | 'busy' | 'dead'

export interface ShellSlotRunInput {
  command: string
  cwdAbsolute: string
  timeoutSec: number
  signal: AbortSignal
}

export interface ShellSlotRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  cancelled: boolean
  /** The shell process died while the command was running (e.g. the command called `exit`). */
  died: boolean
  durationMs: number
}

export interface ShellSlotEvents {
  onStateChange: () => void
  onCommand: (command: string, cwd: string) => void
  onOutput: (stream: 'stdout' | 'stderr', text: string) => void
  onDone: (result: ShellSlotRunResult) => void
}

export interface ShellSlotOptions {
  projectId: string
  projectPath: string
  slotId: number
  slotKey: string
  wslDistro: string
  preferredShell?: string
  events: ShellSlotEvents
}

interface StreamState {
  pending: string
  done: boolean
  output: string
  truncated: boolean
}

interface PendingExecution {
  input: ShellSlotRunInput
  token: string
  startedAt: number
  stdout: StreamState
  stderr: StreamState
  exitCode: number | null
  timer: NodeJS.Timeout | null
  onAbort: () => void
  resolve: (result: ShellSlotRunResult) => void
  settled: boolean
}

function quoteBashSingle(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    child.kill('SIGKILL')
  } catch {
    /* already exited */
  }
}

function appendOutput(state: StreamState, text: string): void {
  if (!text) return
  if (Buffer.byteLength(state.output, 'utf8') >= MAX_OUTPUT_BYTES) {
    state.truncated = true
    return
  }
  const next = state.output + text
  if (Buffer.byteLength(next, 'utf8') > MAX_OUTPUT_BYTES) {
    state.truncated = true
    state.output = next.slice(0, MAX_OUTPUT_BYTES)
    return
  }
  state.output = next
}

function buildPowerShellInitLine(): string {
  const keys = RESTORED_ENV_KEYS.map((key) => `'${key}'`).join(',')
  return [
    `foreach($__k in @(${keys})){ Set-Variable -Name ('__base_' + $__k) -Value ([Environment]::GetEnvironmentVariable($__k)) -Scope Global }`,
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    '$OutputEncoding=[Text.UTF8Encoding]::new($false)',
    "$ProgressPreference='SilentlyContinue'",
    "if($PSVersionTable.PSVersion.Major -ge 7){ $PSStyle.OutputRendering='PlainText' }",
  ].join('; ')
}

export function buildPowerShellCommandLine(input: { command: string; cwdAbsolute: string; token: string }): string {
  // Every line written to `pwsh -Command -` must stay ASCII: pwsh decodes stdin
  // with the console input code page (GB2312 on zh-CN), so an inline non-ASCII
  // cwd corrupts the parse and leaves the shell waiting on an unterminated
  // statement forever. Command and cwd are both passed as base64.
  const b64 = Buffer.from(input.command, 'utf8').toString('base64')
  const cwdB64 = Buffer.from(input.cwdAbsolute, 'utf8').toString('base64')
  const keys = RESTORED_ENV_KEYS.map((key) => `'${key}'`).join(',')
  const restoreEnv = `foreach($__k in @(${keys})){ $__v = Get-Variable -Name ('__base_' + $__k) -ValueOnly -ErrorAction SilentlyContinue; [Environment]::SetEnvironmentVariable($__k, $__v) }`
  const setCwd = `$__cwd=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cwdB64}')); Set-Location -LiteralPath $__cwd`
  const run = `& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))))`
  const tail = [`[Console]::Out.WriteLine('${STDOUT_MARKER_PREFIX}:${input.token}:' + $__code)`, '[Console]::Out.Flush()', `[Console]::Error.WriteLine('${STDERR_MARKER_PREFIX}:${input.token}')`, '[Console]::Error.Flush()'].join('; ')
  return `$global:LASTEXITCODE=0; $__ok=$true; ${restoreEnv}; try { ${setCwd}; & { $ErrorActionPreference='Stop'; ${run} }; $__ok=$? } catch { $__ok=$false; [Console]::Error.WriteLine($_.Exception.Message) }; $__code = if($global:LASTEXITCODE -ne 0){[int]$global:LASTEXITCODE}elseif(-not $__ok){1}else{0}; ${tail}`
}

function buildBashCommandLine(input: { command: string; cwdAbsolute: string; token: string }): string {
  const b64 = Buffer.from(input.command, 'utf8').toString('base64')
  return `( cd -- ${quoteBashSingle(input.cwdAbsolute)} && eval "$(printf %s ${quoteBashSingle(b64)} | base64 -d)"; __agent_code=$?; printf '\\n${STDOUT_MARKER_PREFIX}:${input.token}:%s\\n' "$__agent_code"; printf '\\n${STDERR_MARKER_PREFIX}:${input.token}\\n' 1>&2 )`
}

export class ShellSlot {
  readonly slotKey: string
  readonly projectId: string
  readonly slotId: number
  readonly shell: string

  private readonly projectPath: string
  private readonly wslDistro: string
  private readonly useWsl: boolean
  private readonly windowsShell: ResolvedWindowsPowerShell | null
  private readonly events: ShellSlotEvents

  private child: ChildProcess | null = null
  private status: ShellSlotStatus = 'starting'
  private startedAt = Date.now()
  private lastUsedAt = Date.now()
  private currentCommand: string | null = null
  private currentCwd: string | null = null
  private lastExitCode: number | null = null
  private commandCount = 0
  private pending: PendingExecution | null = null
  private disposed = false

  constructor(options: ShellSlotOptions) {
    this.projectId = options.projectId
    this.projectPath = options.projectPath
    this.slotId = options.slotId
    this.slotKey = options.slotKey
    this.wslDistro = options.wslDistro
    this.events = options.events
    const target = resolveProjectShellTarget(options.projectPath, options.wslDistro)
    this.useWsl = target.useWsl
    // Agent shell is pwsh 7 only; the persistent slot also never falls back to PS5.1.
    this.windowsShell = this.useWsl ? null : resolveWindowsPwshStrict()
    this.shell = this.useWsl ? `wsl:${target.distro}` : 'pwsh'
  }

  getStatus(): ShellSlotStatus {
    return this.status
  }

  getCommandCount(): number {
    return this.commandCount
  }

  getLastUsedAt(): number {
    return this.lastUsedAt
  }

  snapshot() {
    return {
      slotKey: this.slotKey,
      projectId: this.projectId,
      slotId: this.slotId,
      status: this.status,
      command: this.currentCommand,
      cwd: this.currentCwd,
      shell: this.shell,
      startedAt: this.startedAt,
      lastUsedAt: this.lastUsedAt,
      exitCode: this.lastExitCode,
    }
  }

  private setStatus(status: ShellSlotStatus): void {
    if (this.status === status) return
    this.status = status
    this.events.onStateChange()
  }

  start(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let child: ChildProcess
      try {
        if (!this.useWsl && !this.windowsShell) {
          this.status = 'dead'
          reject(new Error(WINDOWS_PWSH_REQUIRED_MESSAGE))
          return
        }
        child = this.useWsl
          ? spawn('wsl.exe', ['-d', this.wslDistro, '-e', 'bash', '-l'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WSL_UTF8: '1' } })
          : spawn(this.windowsShell!.command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } })
      } catch (error) {
        this.status = 'dead'
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }

      this.child = child
      let settled = false
      let timer: NodeJS.Timeout | null = null
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        timer = null
        signal?.removeEventListener('abort', onAbort)
      }
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        cleanup()
        // Suppress the close handler: the slot is being dropped, not idling.
        this.disposed = true
        this.status = 'dead'
        killProcessTree(child)
        reject(error)
      }
      const onAbort = () => fail(new Error('cancelled'))

      timer = setTimeout(() => fail(new Error('The shell did not start in time.')), SHELL_START_TIMEOUT_MS)
      if (signal?.aborted) {
        fail(new Error('cancelled'))
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      child.on('error', (error) => {
        if (!settled) {
          fail(error)
          return
        }
        this.status = 'dead'
        this.failPending()
      })
      child.on('close', () => {
        if (this.disposed) return
        this.status = 'dead'
        this.events.onStateChange()
        if (!settled) {
          fail(new Error('The shell exited before it was ready.'))
          return
        }
        this.failPending()
      })
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdin?.on('error', () => this.failPending())
      child.stdout?.on('data', (chunk: string) => this.consume('stdout', chunk))
      child.stderr?.on('data', (chunk: string) => this.consume('stderr', chunk))
      child.on('spawn', () => {
        if (settled) return
        settled = true
        cleanup()
        this.startedAt = Date.now()
        this.lastUsedAt = this.startedAt
        this.status = 'idle'
        this.events.onStateChange()
        if (!this.useWsl) this.writeLine(buildPowerShellInitLine())
        resolve()
      })
    })
  }

  async execute(input: ShellSlotRunInput): Promise<ShellSlotRunResult> {
    if (this.status !== 'idle' || this.pending || !this.child) {
      throw new Error(`Shell slot ${this.slotKey} is not idle.`)
    }
    const token = randomUUID()
    const startedAt = Date.now()
    this.currentCommand = input.command
    this.currentCwd = input.cwdAbsolute
    // Snapshot lastUsedAt doubles as the busy start time: the rail shows how long
    // a command has been running while status is busy.
    this.lastUsedAt = startedAt
    this.setStatus('busy')
    this.events.onCommand(input.command, input.cwdAbsolute)

    const promise = new Promise<ShellSlotRunResult>((resolve) => {
      const pending: PendingExecution = {
        input,
        token,
        startedAt,
        stdout: { pending: '', done: false, output: '', truncated: false },
        stderr: { pending: '', done: false, output: '', truncated: false },
        exitCode: null,
        timer: null,
        onAbort: () => this.settle('cancelled'),
        resolve,
        settled: false,
      }
      this.pending = pending
      if (input.signal.aborted) {
        pending.onAbort()
        return
      }
      input.signal.addEventListener('abort', pending.onAbort, { once: true })
      pending.timer = setTimeout(() => this.settle('timeout'), Math.min(300, Math.max(5, Math.trunc(input.timeoutSec || 120))) * 1000)
    })

    const line = this.useWsl ? buildBashCommandLine({ command: input.command, cwdAbsolute: wslBridge.toWslPath(input.cwdAbsolute), token }) : buildPowerShellCommandLine({ command: input.command, cwdAbsolute: input.cwdAbsolute, token })
    if (!this.pending) return await promise
    this.writeLine(line)
    return await promise
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.failPending()
    if (this.child) killProcessTree(this.child)
    this.status = 'dead'
    this.events.onStateChange()
  }

  private writeLine(line: string): void {
    const child = this.child
    if (!child?.stdin || child.stdin.destroyed) {
      this.failPending()
      return
    }
    try {
      child.stdin.write(`${line}\n`)
    } catch {
      this.failPending()
    }
  }

  private failPending(): void {
    const pending = this.pending
    if (!pending || pending.settled) return
    pending.settled = true
    this.finish(pending, { died: true })
  }

  private settle(reason: 'timeout' | 'cancelled'): void {
    const pending = this.pending
    if (!pending || pending.settled) return
    pending.settled = true
    if (this.child) killProcessTree(this.child)
    this.status = 'dead'
    this.events.onStateChange()
    this.finish(pending, { timedOut: reason === 'timeout', cancelled: reason === 'cancelled' })
  }

  private consume(stream: 'stdout' | 'stderr', chunk: string): void {
    const pending = this.pending
    if (!pending) return
    const state = stream === 'stdout' ? pending.stdout : pending.stderr
    if (state.done) return
    state.pending += chunk
    const marker = stream === 'stdout' ? `${STDOUT_MARKER_PREFIX}:${pending.token}` : `${STDERR_MARKER_PREFIX}:${pending.token}`
    let emitted = ''
    for (;;) {
      const newline = state.pending.indexOf('\n')
      const markerIndex = state.pending.indexOf(marker)
      if (markerIndex >= 0 && (newline < 0 || markerIndex < newline)) {
        const before = state.pending.slice(0, markerIndex)
        if (before && !this.isWslNoise(stream, before)) {
          appendOutput(state, before)
          emitted += before
        }
        if (stream === 'stdout') {
          const rest = state.pending.slice(markerIndex + marker.length)
          const codeMatch = /^:(-?\d+)/.exec(rest)
          if (codeMatch) pending.exitCode = Number(codeMatch[1])
        }
        state.done = true
        state.pending = ''
        if (emitted) this.events.onOutput(stream, emitted)
        this.maybeFinish(pending)
        return
      }
      if (newline < 0) break
      let line = state.pending.slice(0, newline)
      state.pending = state.pending.slice(newline + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (this.isWslNoise(stream, line)) continue
      appendOutput(state, `${line}\n`)
      emitted += `${line}\n`
    }
    if (emitted) this.events.onOutput(stream, emitted)
  }

  /** wsl.exe itself writes proxy/NAT warnings to stderr; they are not command output. */
  private isWslNoise(stream: 'stdout' | 'stderr', text: string): boolean {
    return this.useWsl && stream === 'stderr' && /^\s*wsl:\s/.test(text)
  }

  private maybeFinish(pending: PendingExecution): void {
    if (pending.settled) return
    if (!pending.stdout.done || !pending.stderr.done) return
    pending.settled = true
    this.finish(pending, {})
  }

  private finish(pending: PendingExecution, flags: { timedOut?: boolean; cancelled?: boolean; died?: boolean }): void {
    if (pending.timer) clearTimeout(pending.timer)
    pending.input.signal.removeEventListener('abort', pending.onAbort)
    this.commandCount += 1
    this.lastUsedAt = Date.now()
    this.lastExitCode = pending.exitCode
    if (this.status === 'busy') this.setStatus('idle')
    this.pending = null
    const result: ShellSlotRunResult = {
      exitCode: pending.exitCode,
      stdout: pending.stdout.output,
      stderr: pending.stderr.output,
      truncated: pending.stdout.truncated || pending.stderr.truncated,
      timedOut: flags.timedOut === true,
      cancelled: flags.cancelled === true,
      died: flags.died === true,
      durationMs: Date.now() - pending.startedAt,
    }
    this.events.onDone(result)
    pending.resolve(result)
  }
}
