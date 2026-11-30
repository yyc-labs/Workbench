import type { CaptureCodeSnapshotResult, CodeFileSnapshotRecord } from '../../../shared/codeSnapshot/types'
import type { CodeSnapshotCaptureService } from './capture-service'
import type { SnapshotIndex, SessionPendingSeed } from './snapshot-index'

/** 抓取是同步 SQLite + 异步读盘，主进程里保持低并发即可，别和转录扫描抢 IO。 */
const DEFAULT_GLOBAL_GATE = 8
/** 单趟每项目软上限：剩下的留在 pending 里，下一趟或下次启动续跑。 */
const DEFAULT_PASS_SOFT_CAP = 500
/** 扫描会成批复用它，聚合一下再开工，避免每条引用起一趟。 */
const DEFAULT_DEBOUNCE_MS = 250

export type BackfillPassResult = {
  attempted: number
  captured: number
  skipped: number
  failed: number
}

export type CodeSnapshotBackfillQueue = {
  /** 扫描侧只需登记：写 pending 行 + 排一趟，绝不在扫描循环里同步抓取。 */
  seed: (seeds: SessionPendingSeed[]) => number
  scheduleProject: (projectId: string) => void
  runPass: (projectId: string) => Promise<BackfillPassResult>
  /** 启动续跑：把仍有 pending 的项目排上队。 */
  resume: (limit?: number) => Promise<number>
  stats: () => { inFlight: number; runningProjects: number; scheduledProjects: number }
  dispose: () => void
}

export type BackfillQueueDependencies = {
  index: SnapshotIndex
  capture: CodeSnapshotCaptureService
  /** 项目已被移除（找不到路径）时不用排队，抓取侧自己会标 skipped。 */
  hasProject: (projectId: string) => boolean
  /** 项目在休眠的 WSL 发行版上时不排队：读 UNC / wsl.exe git 都会把 VM 叫醒，pending 行留给下次。 */
  isWslAsleep?: (projectId: string) => boolean
  globalGate?: number
  passSoftCap?: number
  debounceMs?: number
  onPassDone?: (projectId: string, result: BackfillPassResult) => void
}

function toCaptureRequest(record: CodeFileSnapshotRecord) {
  return {
    projectId: record.projectId,
    sessionId: record.sessionId,
    refKey: record.refKey,
    relativePath: record.sourcePath,
    lineAnchor: record.lineAnchor,
    startLine: record.startLine,
    endLine: record.endLine,
    trigger: record.captureTrigger,
  } as const
}

function tally(result: BackfillPassResult, capture: CaptureCodeSnapshotResult): void {
  if (capture.captureState === 'ok') result.captured += 1
  else if (capture.captureState === 'failed') result.failed += 1
  else result.skipped += 1
}

export function createCodeSnapshotBackfillQueue(deps: BackfillQueueDependencies): CodeSnapshotBackfillQueue {
  const { index, capture } = deps
  const gate = Math.max(1, Math.floor(deps.globalGate ?? DEFAULT_GLOBAL_GATE))
  const passCap = Math.max(1, Math.floor(deps.passSoftCap ?? DEFAULT_PASS_SOFT_CAP))
  const debounceMs = Math.max(0, Math.floor(deps.debounceMs ?? DEFAULT_DEBOUNCE_MS))

  // 队列层唯一的「别叫醒 WSL」闸：休眠项目的 pending 行留着不排、不跑，
  // 下次发行版起来（scheduleProject 再触发）自然续上。显式 runPass 不受此限。
  function wslAsleep(projectId: string): boolean {
    return deps.isWslAsleep?.(projectId) === true
  }

  let inFlight = 0
  const runningProjects = new Set<string>()
  const rerunRequested = new Set<string>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  function releaseTimer(projectId: string): void {
    const timer = timers.get(projectId)
    if (timer) clearTimeout(timer)
    timers.delete(projectId)
  }

  /** 全局闸：跨项目共用同一批并发额度，一趟内部按额度轮转。 */
  async function drainList(records: CodeFileSnapshotRecord[], result: BackfillPassResult): Promise<void> {
    let cursor = 0
    const workers = Array.from({ length: Math.min(gate, records.length) }, async () => {
      while (cursor < records.length) {
        if (disposed) return
        const record = records[cursor]
        cursor += 1
        if (!record) continue
        inFlight += 1
        try {
          tally(result, await capture.capture(toCaptureRequest(record)))
        } catch (error) {
          result.failed += 1
          void error
        } finally {
          inFlight -= 1
        }
      }
    })
    await Promise.all(workers)
  }

  async function runPass(projectId: string): Promise<BackfillPassResult> {
    const result: BackfillPassResult = { attempted: 0, captured: 0, skipped: 0, failed: 0 }
    if (disposed || !projectId) return result
    if (runningProjects.has(projectId)) {
      rerunRequested.add(projectId)
      return result
    }
    runningProjects.add(projectId)
    releaseTimer(projectId)
    try {
      const records = index.listPending(projectId, passCap)
      result.attempted = records.length
      if (records.length > 0) await drainList(records, result)
    } finally {
      runningProjects.delete(projectId)
      deps.onPassDone?.(projectId, result)
      if (rerunRequested.delete(projectId) && !disposed) {
        void runPass(projectId)
      }
    }
    return result
  }

  function scheduleProject(projectId: string): void {
    if (disposed || !projectId || !deps.hasProject(projectId)) return
    if (wslAsleep(projectId)) return
    if (runningProjects.has(projectId)) {
      rerunRequested.add(projectId)
      return
    }
    if (timers.has(projectId)) return
    const timer = setTimeout(() => {
      timers.delete(projectId)
      void runPass(projectId)
    }, debounceMs)
    if (typeof timer === 'object' && timer && typeof timer.unref === 'function') timer.unref()
    timers.set(projectId, timer)
  }

  return {
    seed: (seeds) => {
      if (disposed || seeds.length === 0) return 0
      let inserted = 0
      const touched = new Set<string>()
      for (const seed of seeds) {
        if (!seed.refKey || !seed.projectId) continue
        if (index.seedPending(seed)) inserted += 1
        touched.add(seed.projectId)
      }
      for (const projectId of touched) scheduleProject(projectId)
      return inserted
    },

    scheduleProject,

    runPass,

    resume: async (limit = 20) => {
      if (disposed) return 0
      const projectIds = index.listPendingProjects(Math.max(1, Math.floor(limit) || 1))
      let scheduled = 0
      for (const projectId of projectIds) {
        if (!deps.hasProject(projectId)) continue
        scheduleProject(projectId)
        scheduled += 1
      }
      return scheduled
    },

    stats: () => ({
      inFlight,
      runningProjects: runningProjects.size,
      scheduledProjects: timers.size,
    }),

    dispose: () => {
      disposed = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      rerunRequested.clear()
    },
  }
}
