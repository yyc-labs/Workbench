/**
 * Host Terminal（docs/reference/agent-runtime-architecture.md §8.1 / §8.2）。
 *
 * 独立注册表，不并入用户终端；命令是否执行由 Agent 权限模式决定
 * （Always Ask 由 Agent 先发 session/request_permission），host 只做 critical 硬拒绝
 * 与项目外 cwd 审批。输出遵守单终端字节上限；kill / release 回收整个进程树。
 * 注意：终端是文件系统之外的第二条执行通道，审批是风险控制，不等同于 OS 沙箱。
 */
import { classifyAgentCommand } from '../../../../shared/localAgent/commandPolicy'
import { resolveContainedPath } from './path-security'
import { HostServiceError, type HostApprovalInput } from './filesystem'
import type { HostRequestScope } from './scope'

export interface TerminalSpawnInput {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  /** 协议会话 id：Spawner 用它决定项目环境（Windows / WSL）。 */
  sessionId?: string
}

export interface TerminalChild {
  pid?: number
  onData(listener: (chunk: string) => void): void
  onExit(listener: (code: number | null, signal: string | null) => void): void
  /** 进程真正启动成功；缺少时按「立即启动」处理（测试替身兼容）。 */
  onSpawn?(listener: () => void): void
  /** spawn 失败（ENOENT / EACCES 等）：必须监听，否则 Node 会抛未捕获异常。 */
  onError?(listener: (error: Error) => void): void
  kill(signal?: string): void
}

export type TerminalSpawner = (input: TerminalSpawnInput) => TerminalChild

export interface HostTerminalDeps {
  spawn: TerminalSpawner
  /** 允许直接访问的根；按协议会话作用域返回，找不到会话时用连接 scope 兜底。 */
  roots: (sessionId?: string, scope?: HostRequestScope) => readonly string[]
  realpath: (path: string) => Promise<string>
  approve: (input: HostApprovalInput) => Promise<boolean>
  /** 回收整个进程树（Windows taskkill / POSIX 进程组） */
  killTree?: (pid: number, child: TerminalChild) => Promise<void> | void
  /** 单终端输出上限，默认 1MiB */
  maxOutputBytes?: number
  now?: () => number
}

export interface HostTerminalCreateParams {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  sessionId?: string
  scope?: HostRequestScope
}

export interface HostTerminalOutput {
  output: string
  truncated: boolean
  exitStatus?: { exitCode: number | null; signal: string | null }
}

interface TerminalRecord {
  id: string
  child: TerminalChild
  output: string
  bytes: number
  truncated: boolean
  exitStatus: { exitCode: number | null; signal: string | null } | null
  waiters: Array<(status: { exitCode: number | null; signal: string | null }) => void>
  maxOutputBytes: number
}

const DEFAULT_OUTPUT_LIMIT = 1024 * 1024

export class HostTerminalService {
  private readonly deps: HostTerminalDeps
  private readonly terminals = new Map<string, TerminalRecord>()
  private nextId = 1

  constructor(deps: HostTerminalDeps) {
    this.deps = deps
  }

  private commandLine(command: string, args: readonly string[]): string {
    return [command, ...args].join(' ')
  }

  async create(params: HostTerminalCreateParams): Promise<{ terminalId: string }> {
    const command = params.command?.trim()
    if (!command) throw new HostServiceError('invalid', 'Terminal command is empty')
    const args = params.args ?? []
    const roots = this.deps.roots(params.sessionId, params.scope)
    const cwd = params.cwd ?? roots[0]
    if (!cwd) throw new HostServiceError('invalid', 'Terminal cwd is not configured')

    const resolution = await resolveContainedPath({ candidate: cwd, roots, realpath: this.deps.realpath })
    let resolvedCwd: string
    if (resolution.ok && resolution.path) {
      resolvedCwd = resolution.path
    } else if (resolution.reason === 'invalid') {
      throw new HostServiceError('invalid', `Invalid terminal cwd: ${cwd}`)
    } else {
      const approved = await this.deps.approve({ operation: 'terminal', command: this.commandLine(command, args), path: cwd, ...(params.sessionId ? { sessionId: params.sessionId } : {}) })
      if (!approved) throw new HostServiceError('denied', `Terminal cwd approval denied: ${cwd}`)
      resolvedCwd = await this.deps.realpath(cwd).catch(() => cwd)
    }

    // 命令是否执行由 Agent 的权限模式决定（Always Ask 会先发 session/request_permission）；
    // host 只保留 critical 硬拒绝与项目外 cwd 闸，避免和 Agent 重复弹审批。
    const classification = classifyAgentCommand(this.commandLine(command, args))
    if (classification.level === 'critical') {
      throw new HostServiceError('denied', `Command blocked: ${classification.reason}`)
    }

    const terminalId = `host-term-${this.nextId++}`
    const maxOutputBytes = Math.max(1024, Math.floor(this.deps.maxOutputBytes ?? DEFAULT_OUTPUT_LIMIT))
    let child: TerminalChild
    try {
      child = this.deps.spawn({ command, args, cwd: resolvedCwd, env: params.env ?? {}, ...(params.sessionId ? { sessionId: params.sessionId } : {}) })
    } catch (error) {
      throw new HostServiceError('io', `Failed to start command: ${error instanceof Error ? error.message : String(error)}`)
    }
    const record: TerminalRecord = { id: terminalId, child, output: '', bytes: 0, truncated: false, exitStatus: null, waiters: [], maxOutputBytes }
    this.terminals.set(terminalId, record)

    // spawn 的错误是异步事件；不监听会让主进程直接崩掉，而且请求永远没有响应。
    const supportsSpawnEvent = typeof child.onSpawn === 'function'
    let started = !supportsSpawnEvent
    let resolveStart: (() => void) | null = null
    let rejectStart: ((error: Error) => void) | null = null
    const startPromise = supportsSpawnEvent
      ? new Promise<void>((resolve, reject) => {
          resolveStart = resolve
          rejectStart = reject
        })
      : Promise.resolve()

    child.onError?.((error) => {
      const message = error instanceof Error ? error.message : String(error)
      if (!started) {
        this.terminals.delete(terminalId)
        rejectStart?.(new HostServiceError('io', `Failed to start command: ${message}`))
        return
      }
      record.output += `${record.output ? '\n' : ''}[failed to run] ${message}`
      record.exitStatus = { exitCode: null, signal: null }
      for (const waiter of record.waiters.splice(0)) waiter(record.exitStatus)
    })

    child.onData((chunk) => {
      record.bytes += chunk.length
      record.output += chunk
      if (record.bytes > record.maxOutputBytes) {
        const overflow = record.bytes - record.maxOutputBytes
        record.output = record.output.slice(overflow)
        record.bytes = record.maxOutputBytes
        record.truncated = true
      }
    })
    child.onExit((code, signal) => {
      record.exitStatus = { exitCode: code, signal }
      for (const waiter of record.waiters.splice(0)) waiter(record.exitStatus)
    })

    if (supportsSpawnEvent) {
      child.onSpawn?.(() => {
        started = true
        resolveStart?.()
      })
      await startPromise
    }
    return { terminalId }
  }

  private record(terminalId: string): TerminalRecord {
    const record = this.terminals.get(terminalId)
    if (!record) throw new HostServiceError('invalid', `Unknown terminal: ${terminalId}`)
    return record
  }

  output(terminalId: string): HostTerminalOutput {
    const record = this.record(terminalId)
    return { output: record.output, truncated: record.truncated, ...(record.exitStatus ? { exitStatus: record.exitStatus } : {}) }
  }

  waitForExit(terminalId: string, timeoutMs?: number): Promise<{ exitCode: number | null; signal: string | null }> {
    const record = this.record(terminalId)
    if (record.exitStatus) return Promise.resolve(record.exitStatus)
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      const settle = (status: { exitCode: number | null; signal: string | null }): void => {
        if (timer) clearTimeout(timer)
        resolve(status)
      }
      record.waiters.push(settle)
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          record.waiters = record.waiters.filter((waiter) => waiter !== settle)
          reject(new HostServiceError('io', `Terminal wait timed out: ${terminalId}`))
        }, timeoutMs)
      }
    })
  }

  async kill(terminalId: string): Promise<void> {
    const record = this.record(terminalId)
    if (record.exitStatus) return
    if (record.child.pid && this.deps.killTree) await this.deps.killTree(record.child.pid, record.child)
    else record.child.kill('SIGTERM')
  }

  async release(terminalId: string): Promise<void> {
    const record = this.terminals.get(terminalId)
    if (!record) return
    await this.kill(terminalId).catch(() => undefined)
    this.terminals.delete(terminalId)
  }

  async dispose(): Promise<void> {
    await Promise.allSettled([...this.terminals.keys()].map((terminalId) => this.release(terminalId)))
  }

  get size(): number {
    return this.terminals.size
  }
}
