/**
 * ACP 子进程管理（docs/reference/agent-runtime-architecture.md §5.1 / §13.2）。
 *
 * - stdio 承载 JSON-RPC，stdout 按行切帧；stderr 只保留尾部用于诊断；
 * - 运行环境显式使用项目环境：Windows 直接 spawn，WSL 通过 `wsl.exe -d <distro> --cd <cwd> -e`；
 * - 进程退出 / cancel / release 统一按进程树回收（Windows taskkill /T，POSIX 先 TERM 后 KILL）；
 * - 登记文件保存整条进程链（包装层 + 后代）：Windows `.cmd` shim 在父进程被强杀时会先死，
 *   只登记直接子进程会让真正的 agent 进程在下次启动清扫时永远匹配不上。
 */
import { type ChildProcess, spawn as nodeSpawn, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, extname, join } from 'node:path'
import { toWslPath } from '../../../../infrastructure/environment/wsl'
import type { AgentRuntimeEnv } from '../../../../shared/agentRuntime/types'
import { resolveGitBashPath } from '../git-bash'

export interface AgentCommandSpec {
  command: string
  args: string[]
  env?: Record<string, string>
}

export interface AgentProcessSpec {
  connectionId: string
  env: AgentRuntimeEnv
  cwd: string
  command: AgentCommandSpec
  /** SIGTERM 后等待多久再强杀，默认 3000ms */
  killTimeoutMs?: number
}

export interface LaunchSpec {
  command: string
  args: string[]
  cwd?: string
  env: Record<string, string>
  /** cmd.exe shim 路径包装时置 true：让 Node 原样透传带引号的命令串。 */
  windowsVerbatimArguments?: boolean
}

/** 纯函数：把连接环境翻译成真实启动参数，测试与诊断共用。 */
/** npm 全局安装的 CLI 在 Windows 上只有 `.cmd`/`.bat` shim，Node spawn 不能直接执行，必须经 cmd.exe。 */
const WINDOWS_SHIM_EXTENSIONS = new Set(['.cmd', '.bat'])

function quoteCmdArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

/**
 * Windows 命令解析：按 PATH + PATHEXT 找到真实文件；`.cmd/.bat` 用 `cmd.exe /d /s /c` 包装。
 * `platform`/`exists` 可注入，便于单测（默认读取真实环境）。
 */
export function resolveWindowsLaunch(command: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32') return { command, args }
  let resolved = command
  const hasSeparator = /[\\/]/.test(command)
  if (!hasSeparator && !extname(command)) {
    const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((item) => item.trim())
      .filter(Boolean)
    const directories = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
    search: for (const directory of directories) {
      for (const extension of extensions) {
        const candidate = join(directory, `${command}${extension}`)
        if (exists(candidate)) {
          resolved = candidate
          break search
        }
      }
    }
  }
  if (WINDOWS_SHIM_EXTENSIONS.has(extname(resolved).toLowerCase())) {
    const inner = [quoteCmdArg(resolved), ...args.map(quoteCmdArg)].join(' ')
    // 外层再包一对引号是 cmd /s /c 的标准形态；必须 verbatim 透传，否则 Node 会把引号转义成 \"。
    return { command: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${inner}"`], windowsVerbatimArguments: true }
  }
  return { command: resolved, args }
}

export interface LaunchSpecDeps {
  platform?: NodeJS.Platform
  /** Git Bash 路径；显式传 null 关闭注入，缺省按本机探测（结果进程内缓存）。 */
  gitBashPath?: string | null
}

/**
 * 把 Git Bash 目录前置到 PATH：Agent 内部裸 `bash` 必须命中 Git Bash，
 * 而不是 `C:\Windows\System32\bash.exe`（WSL 启动器，会冷启动整台虚拟机）。
 */
function prependGitBashToPath(env: Record<string, string>, gitBashPath: string | null): void {
  if (!gitBashPath) return
  const binDir = dirname(gitBashPath)
  const existing = env.PATH ?? env.Path ?? ''
  delete env.Path
  const entries = existing.split(delimiter).filter(Boolean)
  const present = entries.some((entry) => entry.trim().toLowerCase() === binDir.toLowerCase())
  env.PATH = (present ? entries : [binDir, ...entries]).join(delimiter)
  // Claude Code 系 CLI 认这个变量；CodeBuddy 等其他 CLI 至少能通过 SHELL 看到可用的 bash。
  if (!env.CLAUDE_CODE_GIT_BASH_PATH) env.CLAUDE_CODE_GIT_BASH_PATH = gitBashPath
  if (!env.SHELL) env.SHELL = gitBashPath
}

export function buildLaunchSpec(spec: AgentProcessSpec, baseEnv: NodeJS.ProcessEnv = process.env, deps: LaunchSpecDeps = {}): LaunchSpec {
  const platform = deps.platform ?? process.platform
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string') env[key] = value
  }
  Object.assign(env, spec.command.env ?? {})
  if (spec.env.kind === 'wsl') {
    return {
      command: 'wsl.exe',
      args: ['-d', spec.env.distro, '--cd', toWslPath(spec.cwd), '-e', spec.command.command, ...spec.command.args],
      env,
    }
  }
  if (platform === 'win32') prependGitBashToPath(env, deps.gitBashPath !== undefined ? deps.gitBashPath : resolveGitBashPath())
  const launch = resolveWindowsLaunch(spec.command.command, spec.command.args, env, platform)
  return { command: launch.command, args: launch.args, cwd: spec.cwd, env, ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) }
}

export interface AgentProcessExit {
  code: number | null
  signal: string | null
  error?: string
}

export interface AgentProcessHandle {
  readonly connectionId: string
  readonly pid: number | undefined
  readonly exited: boolean
  write(text: string): boolean
  onLine(listener: (line: string) => void): () => void
  onStderr(listener: (line: string) => void): () => void
  onExit(listener: (info: AgentProcessExit) => void): () => void
  stderrTail(): string[]
  /** 回收整个进程树；重复调用安全。 */
  kill(reason?: string): Promise<void>
}

export type SpawnLike = (command: string, args: string[], options: SpawnOptions) => ChildProcess

export interface AgentProcessInfo {
  pid: number
  parentPid: number
  image: string
  commandLine: string
}

export interface ProcessRecordTarget {
  pid: number
  /** 启动映像名，清扫时校验，避免 PID 复用被误杀 */
  image: string
  /** 命令行快照；与当前进程不一致时视为 PID 已被复用（任一侧缺失则回退到映像校验） */
  commandLine?: string
}

export interface AgentProcessManagerOptions {
  spawn?: SpawnLike
  /** 保留 stderr 尾部行数，默认 80 */
  stderrTailLines?: number
  /** 单个 stdout 行内缓冲上限（防无换行的巨型输出），默认 16MB */
  maxLineBytes?: number
  /** 进程登记目录：启动时据此清扫上次异常退出遗留的进程树 */
  pidDir?: string
  /** 枚举系统进程（后代补录与孤儿清扫共用）；默认 Windows PowerShell CIM / POSIX ps */
  listProcesses?: () => Promise<AgentProcessInfo[]>
  /** 按 PID 回收进程树；默认 Windows taskkill /T /F、POSIX SIGKILL */
  killTree?: (pid: number) => Promise<void>
  /** 后代补录轮次间隔（测试可缩短），默认 [1500, 4000]ms */
  descendantCaptureDelaysMs?: readonly number[]
}

const DEFAULT_STDERR_TAIL = 80
const DEFAULT_MAX_LINE = 16 * 1024 * 1024
/**
 * Windows 上 `.cmd` shim 的进程链是 `cmd.exe -> codebuddy node`；父进程被强杀时
 * shim 会一起死掉，node 变孤儿且登记 PID 永远对不上。必须在启动后补录整条后代链。
 * 冷启动可能超过首轮间隔，两轮仍无后代才放弃。
 */
const DEFAULT_CAPTURE_DELAYS = [1500, 4000] as const
const LIST_PROCESSES_TIMEOUT_MS = 6000

interface ProcessRecordFile {
  connectionId: string
  /** 旧版单目标字段（直接子进程），保留兼容 */
  pid?: number
  image?: string
  /** 进程树目标：包装层 + 真正承载协议的进程 */
  targets?: ProcessRecordTarget[]
  startedAt: number
}

function pidFileName(connectionId: string): string {
  return `${connectionId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`
}

function runCapture(command: string, args: string[], timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    let output = ''
    let child: ChildProcess
    try {
      child = nodeSpawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      resolve(output)
      return
    }
    const finish = () => {
      clearTimeout(timer)
      resolve(output)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* 已退出 */
      }
      finish()
    }, timeoutMs)
    child.stdout?.on('data', (chunk: Buffer | string) => {
      output += String(chunk)
    })
    child.once('error', finish)
    child.once('exit', finish)
  })
}

/** Windows：经 CIM 一次性拉全量进程（含命令行），统一 UTF-8 输出避免中文路径乱码。 */
const WINDOWS_LIST_PROCESSES_SCRIPT = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;' + 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'

function parseWindowsProcessList(output: string): AgentProcessInfo[] {
  const text = output.trim()
  if (!text) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const infos: AgentProcessInfo[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const pid = record.ProcessId
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) continue
    const parentPid = record.ParentProcessId
    infos.push({
      pid,
      parentPid: typeof parentPid === 'number' ? parentPid : 0,
      image: typeof record.Name === 'string' ? record.Name : '',
      commandLine: typeof record.CommandLine === 'string' ? record.CommandLine : '',
    })
  }
  return infos
}

function parsePosixProcessList(output: string): AgentProcessInfo[] {
  const infos: AgentProcessInfo[] = []
  for (const line of output.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/)
    if (!match) continue
    const pid = Number(match[1])
    if (!Number.isInteger(pid) || pid <= 0) continue
    infos.push({ pid, parentPid: Number(match[2]), image: basename(match[3]), commandLine: match[4] ?? '' })
  }
  return infos
}

async function listProcessesDefault(): Promise<AgentProcessInfo[]> {
  if (process.platform === 'win32') {
    const output = await runCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LIST_PROCESSES_SCRIPT], LIST_PROCESSES_TIMEOUT_MS)
    return parseWindowsProcessList(output)
  }
  const output = await runCapture('ps', ['-e', '-o', 'pid=,ppid=,comm=,args='], LIST_PROCESSES_TIMEOUT_MS)
  return parsePosixProcessList(output)
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM'
  }
}

/** 映像缺失时不杀（旧行为）；任一侧命令行缺失时回退到映像校验。 */
function matchesRecordTarget(current: AgentProcessInfo, target: ProcessRecordTarget): boolean {
  if (!target.image) return false
  if (current.image.toLowerCase() !== target.image.toLowerCase()) return false
  if (target.commandLine && current.commandLine) return current.commandLine.trim() === target.commandLine.trim()
  return true
}

/** 以 root 为根做 BFS，收集整条后代链（含 root 自身）。 */
function collectTreeTargets(processes: AgentProcessInfo[], root: AgentProcessInfo): ProcessRecordTarget[] {
  const childrenByParent = new Map<number, AgentProcessInfo[]>()
  for (const item of processes) {
    const list = childrenByParent.get(item.parentPid)
    if (list) list.push(item)
    else childrenByParent.set(item.parentPid, [item])
  }
  const toTarget = (item: AgentProcessInfo): ProcessRecordTarget => ({
    pid: item.pid,
    image: item.image,
    ...(item.commandLine ? { commandLine: item.commandLine } : {}),
  })
  const targets: ProcessRecordTarget[] = [toTarget(root)]
  const seen = new Set<number>([root.pid])
  const queue = [root.pid]
  while (queue.length > 0) {
    const parent = queue.shift() as number
    for (const child of childrenByParent.get(parent) ?? []) {
      if (seen.has(child.pid)) continue
      seen.add(child.pid)
      targets.push(toTarget(child))
      queue.push(child.pid)
    }
  }
  return targets
}

/** 兼容旧版 `{ pid, image }` 单目标记录。 */
function recordTargets(record: Partial<ProcessRecordFile>): ProcessRecordTarget[] {
  const targets: ProcessRecordTarget[] = []
  const seen = new Set<number>()
  const push = (target: ProcessRecordTarget) => {
    if (!Number.isInteger(target.pid) || target.pid <= 0 || seen.has(target.pid)) return
    seen.add(target.pid)
    targets.push(target)
  }
  for (const candidate of Array.isArray(record.targets) ? record.targets : []) {
    if (!candidate || typeof candidate !== 'object') continue
    const commandLine = (candidate as ProcessRecordTarget).commandLine
    push({
      pid: (candidate as ProcessRecordTarget).pid,
      image: typeof (candidate as ProcessRecordTarget).image === 'string' ? (candidate as ProcessRecordTarget).image : '',
      ...(typeof commandLine === 'string' && commandLine ? { commandLine } : {}),
    })
  }
  if (typeof record.pid === 'number') push({ pid: record.pid, image: typeof record.image === 'string' ? record.image : '' })
  return targets
}

async function killTreeByPid(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await runCapture('taskkill', ['/pid', String(pid), '/T', '/F'])
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* 已退出 */
  }
}

class LineSplitter {
  private buffer = ''
  private readonly maxBytes: number
  private readonly onOverflow?: (droppedBytes: number) => void

  constructor(maxBytes: number, onOverflow?: (droppedBytes: number) => void) {
    this.maxBytes = maxBytes
    this.onOverflow = onOverflow
  }

  push(chunk: string): string[] {
    this.buffer += chunk
    if (!this.buffer.includes('\n')) {
      if (this.buffer.length > this.maxBytes) {
        const dropped = this.buffer.length
        this.buffer = ''
        this.onOverflow?.(dropped)
      }
      return []
    }
    const parts = this.buffer.split('\n')
    this.buffer = parts.pop() ?? ''
    return parts.map((line) => line.replace(/\r$/, '')).filter((line) => line.length > 0)
  }

  flush(): string[] {
    const rest = this.buffer.replace(/\r$/, '')
    this.buffer = ''
    return rest ? [rest] : []
  }
}

class ManagedAgentProcess implements AgentProcessHandle {
  readonly connectionId: string
  private readonly child: ChildProcess
  private readonly killTimeoutMs: number
  private readonly stderrLimit: number
  private readonly stdoutSplitter: LineSplitter
  private readonly stderrSplitter: LineSplitter
  private readonly lineListeners = new Set<(line: string) => void>()
  private readonly stderrListeners = new Set<(line: string) => void>()
  private readonly exitListeners = new Set<(info: AgentProcessExit) => void>()
  private readonly stderrLines: string[] = []
  private killed = false
  private exitInfo: AgentProcessExit | null = null

  constructor(spec: AgentProcessSpec, launch: LaunchSpec, spawnImpl: SpawnLike, options: AgentProcessManagerOptions) {
    this.connectionId = spec.connectionId
    this.killTimeoutMs = spec.killTimeoutMs ?? 3000
    this.stderrLimit = Math.max(1, Math.floor(options.stderrTailLines ?? DEFAULT_STDERR_TAIL))
    const maxLine = Math.max(4096, Math.floor(options.maxLineBytes ?? DEFAULT_MAX_LINE))
    this.stdoutSplitter = new LineSplitter(maxLine, (bytes) => this.pushStderr(`[stdout line dropped: ${bytes} chars without newline]`))
    this.stderrSplitter = new LineSplitter(maxLine)
    this.child = spawnImpl(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    this.child.stdout?.setEncoding('utf8')
    this.child.stderr?.setEncoding('utf8')
    this.child.stdout?.on('data', (chunk: string) => {
      for (const line of this.stdoutSplitter.push(chunk)) this.emitLine(line)
    })
    this.child.stderr?.on('data', (chunk: string) => {
      for (const line of this.stderrSplitter.push(chunk)) this.pushStderr(line)
    })
    this.child.stdout?.on('end', () => {
      for (const line of this.stdoutSplitter.flush()) this.emitLine(line)
    })
    this.child.stderr?.on('end', () => {
      for (const line of this.stderrSplitter.flush()) this.pushStderr(line)
    })
    this.child.on('error', (error) => {
      this.pushStderr(`[spawn error] ${error.message}`)
      this.finish({ code: null, signal: null, error: error.message })
    })
    this.child.on('exit', (code, signal) => this.finish({ code, signal }))
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  get exited(): boolean {
    return this.exitInfo !== null
  }

  private emitLine(line: string): void {
    for (const listener of this.lineListeners) {
      try {
        listener(line)
      } catch {
        /* 消费方异常不能打断读取 */
      }
    }
  }

  private pushStderr(line: string): void {
    if (!line) return
    this.stderrLines.push(line)
    while (this.stderrLines.length > this.stderrLimit) this.stderrLines.shift()
    for (const listener of this.stderrListeners) {
      try {
        listener(line)
      } catch {
        /* 消费方异常不能打断读取 */
      }
    }
  }

  private finish(info: AgentProcessExit): void {
    if (this.exitInfo) return
    this.exitInfo = info
    for (const listener of this.exitListeners) {
      try {
        listener(info)
      } catch {
        /* 消费方异常不能打断退出回调 */
      }
    }
  }

  write(text: string): boolean {
    if (this.exited || this.killed) return false
    try {
      return this.child.stdin?.write(`${text}\n`) ?? false
    } catch {
      return false
    }
  }

  onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener)
    return () => this.lineListeners.delete(listener)
  }

  onStderr(listener: (line: string) => void): () => void {
    this.stderrListeners.add(listener)
    return () => this.stderrListeners.delete(listener)
  }

  onExit(listener: (info: AgentProcessExit) => void): () => void {
    if (this.exitInfo) {
      listener(this.exitInfo)
      return () => undefined
    }
    this.exitListeners.add(listener)
    return () => this.exitListeners.delete(listener)
  }

  stderrTail(): string[] {
    return [...this.stderrLines]
  }

  async kill(reason?: string): Promise<void> {
    if (this.killed || this.exited) return
    this.killed = true
    if (reason) this.pushStderr(`[kill] ${reason}`)
    const pid = this.child.pid
    if (typeof pid === 'number' && process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        try {
          const killer = nodeSpawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
          killer.once('exit', () => resolve())
          killer.once('error', () => resolve())
        } catch {
          resolve()
        }
      })
      try {
        this.child.kill()
      } catch {
        /* 进程可能已退出 */
      }
      return
    }
    try {
      this.child.kill('SIGTERM')
    } catch {
      return
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.child.kill('SIGKILL')
        } catch {
          /* 进程可能已退出 */
        }
        resolve()
      }, this.killTimeoutMs)
      this.onExit(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

export class AgentProcessManager {
  private readonly spawnImpl: SpawnLike
  private readonly options: AgentProcessManagerOptions
  private readonly listProcesses: () => Promise<AgentProcessInfo[]>
  private readonly killTree: (pid: number) => Promise<void>
  private readonly captureDelays: readonly number[]
  private readonly processes = new Map<string, ManagedAgentProcess>()
  private readonly captureTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly pidDir: string | null
  /** 并发补录共用一次进程枚举；结束后清空以便下次重新拉取。 */
  private listing: Promise<AgentProcessInfo[]> | null = null
  /** 登记文件的写入/删除串行化：保证退出时的删除排在所有在途写入之后，不会被复活。 */
  private recordQueue: Promise<void> = Promise.resolve()

  constructor(options: AgentProcessManagerOptions = {}) {
    this.options = options
    this.spawnImpl = options.spawn ?? ((command, args, spawnOptions) => nodeSpawn(command, args, spawnOptions))
    this.listProcesses = options.listProcesses ?? listProcessesDefault
    this.killTree = options.killTree ?? killTreeByPid
    this.captureDelays = options.descendantCaptureDelaysMs ?? DEFAULT_CAPTURE_DELAYS
    this.pidDir = options.pidDir ?? null
  }

  start(spec: AgentProcessSpec): AgentProcessHandle {
    const existing = this.processes.get(spec.connectionId)
    if (existing && !existing.exited) return existing
    const launch = buildLaunchSpec(spec)
    const managed = new ManagedAgentProcess(spec, launch, this.spawnImpl, this.options)
    this.processes.set(spec.connectionId, managed)
    if (typeof managed.pid === 'number') this.trackRecord(spec.connectionId, managed.pid, basename(launch.command))
    managed.onExit(() => {
      if (this.processes.get(spec.connectionId) === managed) this.processes.delete(spec.connectionId)
      this.cancelCapture(spec.connectionId)
      this.removePid(spec.connectionId)
    })
    return managed
  }

  get(connectionId: string): AgentProcessHandle | undefined {
    return this.processes.get(connectionId)
  }

  async stop(connectionId: string, reason?: string): Promise<void> {
    const managed = this.processes.get(connectionId)
    if (!managed) return
    this.processes.delete(connectionId)
    this.cancelCapture(connectionId)
    await managed.kill(reason)
    await this.removePid(connectionId)
  }

  async stopAll(reason?: string): Promise<void> {
    for (const timer of this.captureTimers.values()) clearTimeout(timer)
    this.captureTimers.clear()
    const entries = [...this.processes.values()]
    this.processes.clear()
    await Promise.allSettled(entries.map((managed) => managed.kill(reason)))
    await Promise.allSettled(entries.map((managed) => this.removePid(managed.connectionId)))
  }

  /**
   * 上次异常退出遗留的进程清扫：对登记里的每个目标（含包装层与真正的 agent 进程）
   * 校验映像 + 命令行后按树回收，防止 PID 复用误杀；兼容旧版单目标登记。
   */
  async cleanupOrphans(): Promise<number> {
    const dir = this.pidDir
    if (!dir) return 0
    let files: string[]
    try {
      files = await readdir(dir)
    } catch {
      return 0
    }
    const records: { path: string; input: Partial<ProcessRecordFile> }[] = []
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      const path = join(dir, file)
      let input: Partial<ProcessRecordFile> | null = null
      try {
        input = JSON.parse(await readFile(path, 'utf8')) as Partial<ProcessRecordFile>
      } catch {
        input = null
      }
      records.push({ path, input: input ?? {} })
    }
    if (records.length === 0) return 0
    // 一次枚举全量进程，逐目标比对；取不到进程表时只清理登记文件。
    const processes = await this.listOnce().catch(() => [] as AgentProcessInfo[])
    const live = new Map(processes.map((item) => [item.pid, item]))
    let killed = 0
    const killedPids = new Set<number>()
    for (const { path, input } of records) {
      try {
        for (const target of recordTargets(input)) {
          if (target.pid === process.pid || killedPids.has(target.pid)) continue
          const current = live.get(target.pid)
          if (!current || !matchesRecordTarget(current, target)) continue
          // 同一条链先被上层 /T 杀掉时，后续目标已不在，避免重复计数。
          if (!isPidAlive(target.pid)) continue
          killedPids.add(target.pid)
          await this.killTree(target.pid)
          killed += 1
        }
      } finally {
        await rm(path, { force: true }).catch(() => undefined)
      }
    }
    return killed
  }

  get size(): number {
    return this.processes.size
  }

  private listOnce(): Promise<AgentProcessInfo[]> {
    if (!this.listing) {
      this.listing = this.listProcesses().finally(() => {
        this.listing = null
      })
    }
    return this.listing
  }

  /**
   * 先登记直接子进程，再异步补录后代链：Windows `.cmd` shim 下直接子进程是
   * cmd.exe 包装层，异常退出时它会先死，真正的 agent node 进程必须单独登记。
   */
  private trackRecord(connectionId: string, pid: number, image: string): void {
    if (!this.pidDir) return
    const startedAt = Date.now()
    this.writeRecord(connectionId, [{ pid, image }], startedAt)
    this.scheduleCapture(connectionId, pid, image, startedAt, 0)
  }

  private scheduleCapture(connectionId: string, rootPid: number, rootImage: string, startedAt: number, attempt: number): void {
    if (!this.pidDir) return
    const delay = this.captureDelays[attempt]
    if (delay === undefined) return
    this.cancelCapture(connectionId)
    const timer = setTimeout(() => {
      this.captureTimers.delete(connectionId)
      void this.captureTree(connectionId, rootPid, rootImage, startedAt, attempt)
    }, delay)
    timer.unref?.()
    this.captureTimers.set(connectionId, timer)
  }

  private async captureTree(connectionId: string, rootPid: number, rootImage: string, startedAt: number, attempt: number): Promise<void> {
    if (!this.sameConnectionPid(connectionId, rootPid) || !isPidAlive(rootPid)) return
    const processes = await this.listOnce().catch(() => [] as AgentProcessInfo[])
    const root = processes.find((item) => item.pid === rootPid) ?? { pid: rootPid, parentPid: 0, image: rootImage, commandLine: '' }
    const targets = collectTreeTargets(processes, root)
    // 枚举期间进程可能已退出，退出后不再写回，避免复活已删除的登记。
    if (!this.sameConnectionPid(connectionId, rootPid)) return
    this.writeRecord(connectionId, targets, startedAt)
    // 冷启动可能慢于首轮间隔：仍无后代时再等一轮。
    if (targets.length <= 1) this.scheduleCapture(connectionId, rootPid, rootImage, startedAt, attempt + 1)
  }

  private sameConnectionPid(connectionId: string, pid: number): boolean {
    const managed = this.processes.get(connectionId)
    return Boolean(managed && !managed.exited && managed.pid === pid)
  }

  private cancelCapture(connectionId: string): void {
    const timer = this.captureTimers.get(connectionId)
    if (!timer) return
    clearTimeout(timer)
    this.captureTimers.delete(connectionId)
  }

  private writeRecord(connectionId: string, targets: ProcessRecordTarget[], startedAt: number): void {
    const dir = this.pidDir
    if (!dir) return
    const record: ProcessRecordFile = { connectionId, targets, startedAt }
    void this.enqueueRecord(async () => {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, pidFileName(connectionId)), JSON.stringify(record), 'utf8')
    })
  }

  private async removePid(connectionId: string): Promise<void> {
    const dir = this.pidDir
    if (!dir) return
    // Windows 上刚写完的文件可能被扫描器短暂占用，带重试删除。
    await this.enqueueRecord(() => rm(join(dir, pidFileName(connectionId)), { force: true, maxRetries: 5, retryDelay: 50 }))
  }

  private enqueueRecord(task: () => Promise<void>): Promise<void> {
    const next = this.recordQueue.then(task, task)
    this.recordQueue = next.catch(() => undefined)
    return this.recordQueue
  }
}
