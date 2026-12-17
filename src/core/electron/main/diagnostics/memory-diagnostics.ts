import v8 from 'node:v8'
import vm from 'node:vm'
import { app } from 'electron'
import type { AppProcessMetricSnapshot, MainProcessHeapSpaceSnapshot, MainProcessHeapStatisticsSnapshot, MainProcessMemoryUsageSnapshot, MemoryDiagnosticsOptions, MemoryDiagnosticsSnapshot } from '../../../shared/diagnostics'

let cachedGc: (() => void) | null | undefined

/**
 * 主进程默认没有 --expose-gc：按需打开 flag 并从新上下文取 gc，
 * 只在显式 forceGc 时使用，避免诊断接口影响正常运行的 GC 节奏。
 */
function resolveGc(): (() => void) | null {
  if (cachedGc !== undefined) return cachedGc
  try {
    v8.setFlagsFromString('--expose_gc')
    const candidate = vm.runInNewContext('gc') as unknown
    cachedGc = typeof candidate === 'function' ? (candidate as () => void) : null
  } catch {
    cachedGc = null
  }
  return cachedGc
}

function snapshotMemoryUsage(): MainProcessMemoryUsageSnapshot {
  const usage = process.memoryUsage()
  return {
    rss: usage.rss,
    heapTotal: usage.heapTotal,
    heapUsed: usage.heapUsed,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers,
  }
}

function snapshotHeapStatistics(): MainProcessHeapStatisticsSnapshot {
  const stats = v8.getHeapStatistics()
  return {
    total_heap_size: stats.total_heap_size,
    total_heap_size_executable: stats.total_heap_size_executable,
    total_physical_size: stats.total_physical_size,
    total_available_size: stats.total_available_size,
    used_heap_size: stats.used_heap_size,
    heap_size_limit: stats.heap_size_limit,
    malloced_memory: stats.malloced_memory,
    peak_malloced_memory: stats.peak_malloced_memory,
    does_zap_garbage: stats.does_zap_garbage,
    number_of_native_contexts: stats.number_of_native_contexts,
    number_of_detached_contexts: stats.number_of_detached_contexts,
    total_global_handles_size: stats.total_global_handles_size,
    used_global_handles_size: stats.used_global_handles_size,
    external_memory: stats.external_memory,
  }
}

function snapshotHeapSpaces(): MainProcessHeapSpaceSnapshot[] {
  return v8.getHeapSpaceStatistics().map((space) => ({
    space_name: space.space_name,
    space_size: space.space_size,
    space_used_size: space.space_used_size,
    space_available_size: space.space_available_size,
    physical_space_size: space.physical_space_size,
  }))
}

function snapshotAppMetrics(): AppProcessMetricSnapshot[] {
  return app.getAppMetrics().map((metric) => ({
    pid: metric.pid,
    type: metric.type,
    ...(metric.name ? { name: metric.name } : {}),
    ...(metric.serviceName ? { serviceName: metric.serviceName } : {}),
    creationTime: metric.creationTime,
    cpu: {
      percentCPUUsage: metric.cpu.percentCPUUsage,
      idleWakeupsPerSecond: metric.cpu.idleWakeupsPerSecond,
      ...(typeof metric.cpu.cumulativeCPUUsage === 'number' ? { cumulativeCPUUsage: metric.cpu.cumulativeCPUUsage } : {}),
    },
    memory: {
      workingSetSize: metric.memory.workingSetSize,
      peakWorkingSetSize: metric.memory.peakWorkingSetSize,
      ...(typeof metric.memory.privateBytes === 'number' ? { privateBytes: metric.memory.privateBytes } : {}),
    },
    ...(typeof metric.sandboxed === 'boolean' ? { sandboxed: metric.sandboxed } : {}),
  }))
}

export function collectMemoryDiagnostics(options: MemoryDiagnosticsOptions = {}): MemoryDiagnosticsSnapshot {
  let gcForced = false
  if (options.forceGc === true) {
    const gc = resolveGc()
    if (gc) {
      // 两次：第一次标记清除，第二次压缩老生代，结果更接近真实 live heap。
      gc()
      gc()
      gcForced = true
    }
  }
  return {
    timestamp: Date.now(),
    gcForced,
    main: {
      pid: process.pid,
      memoryUsage: snapshotMemoryUsage(),
      heapStatistics: snapshotHeapStatistics(),
      heapSpaceStatistics: snapshotHeapSpaces(),
    },
    appMetrics: snapshotAppMetrics(),
  }
}
