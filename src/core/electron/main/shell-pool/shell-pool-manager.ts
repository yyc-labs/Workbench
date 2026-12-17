import type { ShellPoolEvent, ShellPoolSlotSnapshot } from '../../../shared/shellPool'
import { agentSlotProcessKey, parseAgentSlotProcessKey } from '../../../shared/shellPool'
import type { RunCommandResult } from '../local-agent/command-runner'
import { ShellSlot, type ShellSlotRunResult } from './shell-slot'

const MAX_SLOTS_PER_PROJECT = 3
const MAX_SLOTS_TOTAL = 8
const IDLE_TTL_MS = 10 * 60_000
const MAX_COMMANDS_PER_SLOT = 50
const OUTPUT_FLUSH_MS = 60
const OUTPUT_FLUSH_CHARS = 4_096

export interface ShellPoolRunRequest {
  projectId: string
  projectPath: string
  command: string
  cwdAbsolute: string
  timeoutSec: number
  signal: AbortSignal
  wslDistro: string
  preferredShell?: string
}

export interface ShellPoolWarmRequest {
  projectId: string
  projectPath: string
  wslDistro: string
  preferredShell?: string
}

interface PoolWaiter {
  request: ShellPoolRunRequest
  resolve: (slot: ShellSlot | null) => void
  reject: (error: Error) => void
  signal: AbortSignal
  onAbort: () => void
}

interface ProjectPool {
  projectId: string
  projectPath: string
  slots: ShellSlot[]
  waiters: PoolWaiter[]
  nextSlotId: number
  idleTimer: NodeJS.Timeout | null
}

interface OutputBuffer {
  stdout: string
  stderr: string
  timer: NodeJS.Timeout | null
}

export interface ShellPoolManagerOptions {
  emit: (event: ShellPoolEvent) => void
  maxSlotsPerProject?: number
  maxSlotsTotal?: number
  idleTtlMs?: number
  maxCommandsPerSlot?: number
}

export type ShellPoolManager = ReturnType<typeof createShellPoolManager>

function cancelledResult(): RunCommandResult {
  return { exitCode: null, stdout: '', stderr: '', truncated: false, timedOut: false, cancelled: true, durationMs: 0 }
}

/**
 * Project-scoped pool of persistent shells (pwsh 7 native / WSL bash).
 *
 * One slot runs at most one command; idle slots are reused, extra slots are
 * created on demand up to a per-project and a global cap. Commands that time
 * out or are cancelled kill the shell process tree and drop the slot — a
 * piped shell cannot reliably interrupt a single child command.
 *
 * Windows-only by design: other platforms keep the one-shot runner.
 */
export function createShellPoolManager(options: ShellPoolManagerOptions) {
  const maxSlotsPerProject = options.maxSlotsPerProject ?? MAX_SLOTS_PER_PROJECT
  const maxSlotsTotal = options.maxSlotsTotal ?? MAX_SLOTS_TOTAL
  const idleTtlMs = options.idleTtlMs ?? IDLE_TTL_MS
  const maxCommandsPerSlot = options.maxCommandsPerSlot ?? MAX_COMMANDS_PER_SLOT

  const pools = new Map<string, ProjectPool>()
  const outputBuffers = new Map<string, OutputBuffer>()
  /** Slots handed to a caller but not released yet — never reassigned. */
  const reserved = new Set<ShellSlot>()

  function totalSlots(): number {
    let total = 0
    for (const pool of pools.values()) total += pool.slots.length
    return total
  }

  function canCreate(pool: ProjectPool): boolean {
    return pool.slots.length < maxSlotsPerProject && totalSlots() < maxSlotsTotal
  }

  function emitSlot(slot: ShellSlot): void {
    options.emit({ kind: 'slot', slot: slot.snapshot() as ShellPoolSlotSnapshot })
  }

  function flushOutput(slotKey: string): void {
    const buffer = outputBuffers.get(slotKey)
    if (!buffer) return
    if (buffer.timer) {
      clearTimeout(buffer.timer)
      buffer.timer = null
    }
    const now = Date.now()
    for (const stream of ['stdout', 'stderr'] as const) {
      const text = buffer[stream]
      if (!text) continue
      buffer[stream] = ''
      options.emit({ kind: 'output', slotKey, stream, text, at: now })
    }
  }

  function queueOutput(slotKey: string, stream: 'stdout' | 'stderr', text: string): void {
    let buffer = outputBuffers.get(slotKey)
    if (!buffer) {
      buffer = { stdout: '', stderr: '', timer: null }
      outputBuffers.set(slotKey, buffer)
    }
    buffer[stream] += text
    if (buffer.stdout.length + buffer.stderr.length >= OUTPUT_FLUSH_CHARS) {
      flushOutput(slotKey)
      return
    }
    if (!buffer.timer) buffer.timer = setTimeout(() => flushOutput(slotKey), OUTPUT_FLUSH_MS)
  }

  function clearOutputBuffer(slotKey: string): void {
    const buffer = outputBuffers.get(slotKey)
    if (!buffer) return
    if (buffer.timer) clearTimeout(buffer.timer)
    outputBuffers.delete(slotKey)
  }

  function ensurePool(input: { projectId: string; projectPath: string }): ProjectPool {
    let pool = pools.get(input.projectId)
    if (pool && pool.projectPath !== input.projectPath) {
      releaseProject(input.projectId)
      pool = undefined
    }
    if (!pool) {
      pool = { projectId: input.projectId, projectPath: input.projectPath, slots: [], waiters: [], nextSlotId: 0, idleTimer: null }
      pools.set(input.projectId, pool)
    }
    return pool
  }

  function createSlot(pool: ProjectPool, request: ShellPoolWarmRequest, signal?: AbortSignal): Promise<ShellSlot | null> {
    pool.nextSlotId += 1
    const slotId = pool.nextSlotId
    const slotKey = agentSlotProcessKey(pool.projectId, slotId)
    const slot = new ShellSlot({
      projectId: pool.projectId,
      projectPath: pool.projectPath,
      slotId,
      slotKey,
      wslDistro: request.wslDistro,
      preferredShell: request.preferredShell,
      events: {
        onStateChange: () => emitSlot(slot),
        onCommand: (command, cwd) => options.emit({ kind: 'command', slotKey, command, cwd, at: Date.now() }),
        onOutput: (stream, text) => queueOutput(slotKey, stream, text),
        onDone: (result: ShellSlotRunResult) => {
          flushOutput(slotKey)
          options.emit({ kind: 'done', slotKey, exitCode: result.exitCode, durationMs: result.durationMs, timedOut: result.timedOut, cancelled: result.cancelled, at: Date.now() })
        },
      },
    })
    pool.slots.push(slot)
    emitSlot(slot)
    return slot.start(signal).then(
      () => {
        scheduleIdle(pool)
        return slot
      },
      () => {
        removeSlot(pool, slot)
        return null
      },
    )
  }

  function removeSlot(pool: ProjectPool, slot: ShellSlot): void {
    reserved.delete(slot)
    const index = pool.slots.indexOf(slot)
    if (index < 0) return
    pool.slots.splice(index, 1)
    clearOutputBuffer(slot.slotKey)
    options.emit({ kind: 'slot-remove', slotKey: slot.slotKey })
    // A freed slot may be the capacity a waiter was waiting for.
    pump(pool)
    scheduleIdle(pool)
  }

  function disposeSlot(pool: ProjectPool, slot: ShellSlot): void {
    slot.dispose()
    removeSlot(pool, slot)
  }

  function pump(pool: ProjectPool): void {
    while (pool.waiters.length > 0) {
      const waiter = pool.waiters[0]
      const idle = pool.slots.find((slot) => slot.getStatus() === 'idle' && !reserved.has(slot))
      if (idle) {
        pool.waiters.shift()
        waiter.signal.removeEventListener('abort', waiter.onAbort)
        reserved.add(idle)
        waiter.resolve(idle)
        continue
      }
      // A slot is still booting: wait for it instead of spawning a second one.
      if (pool.slots.some((slot) => slot.getStatus() === 'starting')) break
      if (canCreate(pool)) {
        pool.waiters.shift()
        waiter.signal.removeEventListener('abort', waiter.onAbort)
        void createSlot(pool, waiter.request, waiter.request.signal).then((slot) => {
          if (!slot) {
            waiter.resolve(null)
            return
          }
          if (waiter.signal.aborted) {
            // Caller left while the shell was booting: hand it to the next waiter.
            waiter.resolve(null)
            pump(pool)
            return
          }
          reserved.add(slot)
          waiter.resolve(slot)
          pump(pool)
        })
        continue
      }
      break
    }
  }

  function scheduleIdle(pool: ProjectPool): void {
    if (pool.idleTimer) clearTimeout(pool.idleTimer)
    pool.idleTimer = setTimeout(() => {
      pool.idleTimer = null
      if (pool.waiters.length > 0) return
      // 空闲超时后回收全部空闲 shell（包括最后一个），不给每个用过的项目永久留常驻 shell。
      const idle = pool.slots.filter((slot) => slot.getStatus() === 'idle')
      for (const slot of idle) disposeSlot(pool, slot)
      // disposeSlot 会再排一次定时器；池已空就直接移除，避免空池常驻定时器。
      if (pool.slots.length === 0 && pool.waiters.length === 0) {
        if (pool.idleTimer) {
          clearTimeout(pool.idleTimer)
          pool.idleTimer = null
        }
        pools.delete(pool.projectId)
      }
    }, idleTtlMs)
  }

  function acquire(pool: ProjectPool, request: ShellPoolRunRequest): Promise<ShellSlot | null> {
    return new Promise<ShellSlot | null>((resolve, reject) => {
      const waiter: PoolWaiter = {
        request,
        resolve,
        reject,
        signal: request.signal,
        onAbort: () => {
          const index = pool.waiters.indexOf(waiter)
          if (index >= 0) pool.waiters.splice(index, 1)
          reject(new Error('cancelled'))
        },
      }
      if (request.signal.aborted) {
        reject(new Error('cancelled'))
        return
      }
      pool.waiters.push(waiter)
      request.signal.addEventListener('abort', waiter.onAbort, { once: true })
      pump(pool)
    })
  }

  function release(pool: ProjectPool, slot: ShellSlot): void {
    reserved.delete(slot)
    if (slot.getStatus() === 'dead' || slot.getCommandCount() >= maxCommandsPerSlot) {
      disposeSlot(pool, slot)
      return
    }
    pump(pool)
    scheduleIdle(pool)
  }

  /**
   * Execute one approved command. Resolves null when the pool cannot serve
   * (non-Windows host or the shell failed to spawn) — the caller falls back
   * to the one-shot runner.
   */
  async function run(request: ShellPoolRunRequest): Promise<RunCommandResult | null> {
    if (process.platform !== 'win32') return null
    if (request.signal.aborted) return cancelledResult()
    const pool = ensurePool(request)
    if (pool.idleTimer) {
      clearTimeout(pool.idleTimer)
      pool.idleTimer = null
    }
    let slot: ShellSlot | null
    try {
      slot = await acquire(pool, request)
    } catch {
      return request.signal.aborted ? cancelledResult() : null
    }
    if (!slot) return request.signal.aborted ? cancelledResult() : null
    if (request.signal.aborted) {
      release(pool, slot)
      return cancelledResult()
    }

    const activeSlot = slot
    let result: ShellSlotRunResult
    try {
      result = await activeSlot.execute({
        command: request.command,
        cwdAbsolute: request.cwdAbsolute,
        timeoutSec: request.timeoutSec,
        signal: request.signal,
      })
    } catch {
      disposeSlot(pool, activeSlot)
      return null
    } finally {
      release(pool, activeSlot)
    }

    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      truncated: result.truncated,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      durationMs: result.durationMs,
    }
  }

  /** Start one resident shell without waiting for a command (fire-and-forget). */
  function warm(request: ShellPoolWarmRequest): void {
    if (process.platform !== 'win32') return
    const pool = ensurePool(request)
    if (pool.slots.length > 0) return
    if (!canCreate(pool)) return
    void createSlot(pool, request)
  }

  /** Dispose every slot of a project (worker idle shutdown / project removed). */
  function releaseProject(projectId: string): void {
    const pool = pools.get(projectId)
    if (!pool) return
    if (pool.idleTimer) {
      clearTimeout(pool.idleTimer)
      pool.idleTimer = null
    }
    for (const waiter of pool.waiters.splice(0)) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
      waiter.reject(new Error('Agent shell pool released.'))
    }
    for (const slot of [...pool.slots]) {
      slot.dispose()
      clearOutputBuffer(slot.slotKey)
      options.emit({ kind: 'slot-remove', slotKey: slot.slotKey })
    }
    pool.slots = []
    pools.delete(projectId)
  }

  function stopSlot(slotKey: string): boolean {
    const parsed = parseAgentSlotProcessKey(slotKey)
    if (!parsed) return false
    const pool = pools.get(parsed.projectId)
    const slot = pool?.slots.find((entry) => entry.slotKey === slotKey)
    if (!pool || !slot) return false
    disposeSlot(pool, slot)
    return true
  }

  function listSlots(): ShellPoolSlotSnapshot[] {
    const result: ShellPoolSlotSnapshot[] = []
    for (const pool of pools.values()) {
      for (const slot of pool.slots) result.push(slot.snapshot() as ShellPoolSlotSnapshot)
    }
    return result
  }

  function disposeAll(): void {
    for (const pool of [...pools.values()]) {
      if (pool.idleTimer) clearTimeout(pool.idleTimer)
      for (const waiter of pool.waiters.splice(0)) {
        waiter.signal.removeEventListener('abort', waiter.onAbort)
        waiter.reject(new Error('Agent shell pool disposed.'))
      }
      for (const slot of pool.slots) {
        slot.dispose()
        clearOutputBuffer(slot.slotKey)
      }
      pool.slots = []
    }
    pools.clear()
  }

  return {
    run,
    warm,
    releaseProject,
    stopSlot,
    listSlots,
    disposeAll,
  }
}
