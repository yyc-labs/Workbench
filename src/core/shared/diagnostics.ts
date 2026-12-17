/**
 * 主进程内存诊断快照（主进程侧 app.getAppMetrics() + process.memoryUsage() + V8 堆统计）。
 * 供开发/排查通过 `window.electronAPI.getMemoryDiagnostics()` 直接读取，区分 live heap 与 V8 高水位。
 */
export interface MemoryDiagnosticsOptions {
  /** 采样前先主动触发两次 GC，得到更接近真实 live heap 的数值。 */
  forceGc?: boolean
}

export interface MainProcessMemoryUsageSnapshot {
  rss: number
  heapTotal: number
  heapUsed: number
  external: number
  arrayBuffers: number
}

export interface MainProcessHeapStatisticsSnapshot {
  total_heap_size: number
  total_heap_size_executable: number
  total_physical_size: number
  total_available_size: number
  used_heap_size: number
  heap_size_limit: number
  malloced_memory: number
  peak_malloced_memory: number
  does_zap_garbage: number
  number_of_native_contexts: number
  number_of_detached_contexts: number
  total_global_handles_size: number
  used_global_handles_size: number
  external_memory: number
}

export interface MainProcessHeapSpaceSnapshot {
  space_name: string
  space_size: number
  space_used_size: number
  space_available_size: number
  physical_space_size: number
}

export interface AppProcessCpuSnapshot {
  percentCPUUsage: number
  idleWakeupsPerSecond: number
  cumulativeCPUUsage?: number
}

export interface AppProcessMemorySnapshot {
  workingSetSize: number
  peakWorkingSetSize: number
  privateBytes?: number
}

export interface AppProcessMetricSnapshot {
  pid: number
  type: string
  name?: string
  serviceName?: string
  creationTime: number
  cpu: AppProcessCpuSnapshot
  memory: AppProcessMemorySnapshot
  sandboxed?: boolean
}

export interface MemoryDiagnosticsSnapshot {
  timestamp: number
  gcForced: boolean
  main: {
    pid: number
    memoryUsage: MainProcessMemoryUsageSnapshot
    heapStatistics: MainProcessHeapStatisticsSnapshot
    heapSpaceStatistics: MainProcessHeapSpaceSnapshot[]
  }
  appMetrics: AppProcessMetricSnapshot[]
}
