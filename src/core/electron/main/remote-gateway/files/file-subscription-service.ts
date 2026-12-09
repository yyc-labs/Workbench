import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { detectProjectEnvironment } from '../../../../shared/projectEnvironment'
import type { AppConfig, ProjectFileExternalChangeEvent, ProjectTreeChangedEvent } from '../../../../shared/types'
import type { RemoteConnection } from '../gateway/connection'
import type { RemoteConnectionManager } from '../gateway/connection-manager'
import { projectIdOfPath, resolveRemoteProjectPath } from './project-path-lookup'

/** 每设备订阅上限：限制“手滑展开十几层”带来的读写量（docs/todo/27 §5.1）。 */
export const MAX_REMOTE_FILE_DIRS = 128
export const MAX_REMOTE_FILE_FILES = 8

/** L3 合并窗口：与 tree-watcher 的 700ms 结构聚合叠加，稳态下行 ≤ 1 条/秒。 */
const DIRTY_MERGE_MS = 1_000

/** 单条 `files.dirty` 能携带的目录上限；超出即折叠成「整体失效」，避免夹带巨型数组。 */
const MAX_DIRTY_DIRS_PER_EVENT = 64

type ConnectionSubscription = {
  projectId: string
  projectPath: string
  dirs: Set<string>
  files: Set<string>
  /** 是否已为该连接挂了 remote 监听（replace 语义下避免重复计数）。 */
  watching: boolean
}

type PendingDirty = {
  dirs: Set<string>
  rootChanged: boolean
  timer: NodeJS.Timeout | null
}

/** 手机端订阅后需要反向驱动桌面 watcher 的最小端口：只暴露文件树监听的几个方法。 */
export type FileWatchPort = {
  watch(projectPath: string, source: 'remote'): void
  unwatch(projectPath: string, source: 'remote'): void
  trackFiles(projectPath: string, relativePaths: readonly string[]): void
  untrackFiles(projectPath: string, relativePaths: readonly string[]): void
}

export type FileSubscriptionServiceDeps = {
  loadConfig: () => AppConfig
  /** 网关重启/停止时连接管理器可能为空，取用时再问。 */
  getConnections: () => RemoteConnectionManager | null
  watchPort: FileWatchPort
  /** L3 合并窗口；默认 1000ms，单测可缩短。 */
  dirtyMergeMs?: number
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
  now?: () => number
}

export type SubscribeInput = {
  projectId: string
  dirs?: string[]
  files?: string[]
}

export type SubscribeResult = {
  projectId: string
  accepted: { dirs: string[]; files: string[] }
  rejected: string[]
  remaining: { dirs: number; files: number }
}

/** 目录路径归一化：统一 posix、去掉冗余前后缀，根目录一律用 '' 表示。 */
function normalizeDir(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+$/, '')
}

function normalizeFile(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
}

function uniqueList<T>(values: readonly T[] | undefined, normalize: (value: string) => string): string[] {
  const seen = new Set<string>()
  for (const value of values ?? []) {
    if (typeof value !== 'string') continue
    const normalized = normalize(value)
    seen.add(normalized)
  }
  return Array.from(seen)
}

/**
 * 每个连接持有一份「视口订阅」：已展开的目录 + 正在预览的文件。
 *
 * 职责边界：本服务只做订阅记账、桌面 watcher 的反向驱动与下行合并；
 * 目录列举/文件读取仍在 `project-file` 域（`remote-files-service`），由 router 调。
 */
export class FileSubscriptionService {
  private readonly deps: FileSubscriptionServiceDeps
  private readonly subscriptions = new Map<string, ConnectionSubscription>()
  private readonly pending = new Map<string, PendingDirty>()

  constructor(deps: FileSubscriptionServiceDeps) {
    this.deps = deps
  }

  /** 灰度开关（Q3）：off = 完全不推；auto = WSL 项目不推（后台触碰 UNC 会冷启动发行版）。 */
  private isPushEnabled(projectPath: string): boolean {
    const mode = this.deps.loadConfig().remoteGateway?.filesPush ?? 'auto'
    if (mode === 'off') return false
    if (mode === 'on') return true
    return detectProjectEnvironment(projectPath) !== 'ubuntu'
  }

  subscribe(connection: RemoteConnection, input: SubscribeInput): SubscribeResult {
    const config = this.deps.loadConfig()
    const projectPath = resolveRemoteProjectPath(config, input.projectId)
    if (!projectPath) throw new Error('PROJECT_NOT_FOUND')

    const requestedDirs = uniqueList(input.dirs, normalizeDir)
    const requestedFiles = uniqueList(input.files, normalizeFile)

    // 每连接同一时刻只订阅一个项目：换项目即整体替换，避免多项目 watcher 无界增长。
    const previous = this.subscriptions.get(connection.id)
    if (previous && previous.projectId !== input.projectId) this.release(connection.id)

    const dirs = new Set<string>()
    const files = new Set<string>()
    const rejected: string[] = []
    for (const dir of requestedDirs) {
      if (dirs.size >= MAX_REMOTE_FILE_DIRS) rejected.push(dir)
      else dirs.add(dir)
    }
    for (const file of requestedFiles) {
      if (files.size >= MAX_REMOTE_FILE_FILES) rejected.push(file)
      else files.add(file)
    }

    const before = this.subscriptions.get(connection.id)
    const beforeFiles = before?.files ?? new Set<string>()
    const addedFiles = [...files].filter((file) => !beforeFiles.has(file))
    const removedFiles = [...beforeFiles].filter((file) => !files.has(file))

    if (!before || !before.watching) {
      this.deps.watchPort.watch(projectPath, 'remote')
    }
    if (addedFiles.length > 0) this.deps.watchPort.trackFiles(projectPath, addedFiles)
    if (removedFiles.length > 0) this.deps.watchPort.untrackFiles(projectPath, removedFiles)

    this.subscriptions.set(connection.id, {
      projectId: input.projectId,
      projectPath,
      dirs,
      files,
      watching: true,
    })

    return {
      projectId: input.projectId,
      accepted: { dirs: [...dirs], files: [...files] },
      rejected,
      remaining: { dirs: Math.max(0, MAX_REMOTE_FILE_DIRS - dirs.size), files: Math.max(0, MAX_REMOTE_FILE_FILES - files.size) },
    }
  }

  unsubscribe(connection: RemoteConnection, input: { all?: boolean; projectId?: string; dirs?: string[]; files?: string[] }): { remaining: { dirs: number; files: number } } {
    if (input.all || (!input.projectId && !input.dirs && !input.files)) {
      this.release(connection.id)
      return { remaining: { dirs: 0, files: 0 } }
    }
    const current = this.subscriptions.get(connection.id)
    if (!current) return { remaining: { dirs: 0, files: 0 } }
    if (input.projectId && input.projectId !== current.projectId) {
      return { remaining: { dirs: current.dirs.size, files: current.files.size } }
    }

    const dirs = new Set(current.dirs)
    for (const dir of uniqueList(input.dirs, normalizeDir)) dirs.delete(dir)
    const files = new Set(current.files)
    const removals: string[] = []
    for (const file of uniqueList(input.files, normalizeFile)) {
      if (files.delete(file)) removals.push(file)
    }
    if (removals.length > 0) this.deps.watchPort.untrackFiles(current.projectPath, removals)

    current.dirs = dirs
    current.files = files
    // 目录/文件都退空等价于退订：释放 watcher 引用，让宽限期正常接手。
    if (dirs.size === 0 && files.size === 0) {
      this.release(connection.id)
      return { remaining: { dirs: 0, files: 0 } }
    }
    return { remaining: { dirs: dirs.size, files: files.size } }
  }

  /** 连接关闭 / 设备撤销 / 网关停止时调用：释放该连接的全部订阅与 watcher 引用。 */
  release(connectionId: string): void {
    const current = this.subscriptions.get(connectionId)
    if (!current) return
    this.subscriptions.delete(connectionId)
    if (current.files.size > 0) this.deps.watchPort.untrackFiles(current.projectPath, [...current.files])
    if (current.watching) this.deps.watchPort.unwatch(current.projectPath, 'remote')
    this.dropPending(current.projectId)
  }

  releaseAll(): void {
    for (const connectionId of [...this.subscriptions.keys()]) this.release(connectionId)
    for (const projectId of [...this.pending.keys()]) this.dropPending(projectId)
  }

  /** 树结构变化（增删/重命名）：按订阅命中裁剪后合并下发。 */
  onProjectTreeChanged(event: ProjectTreeChangedEvent): void {
    const projectId = projectIdOfPath(event.projectPath)
    if (!projectId) return
    if (!this.hasSubscriberFor(projectId)) return
    if (!this.isPushEnabled(event.projectPath)) return

    let entry = this.pending.get(projectId)
    if (!entry) {
      entry = { dirs: new Set(), rootChanged: false, timer: null }
      this.pending.set(projectId, entry)
    }
    for (const dir of event.directories ?? []) entry.dirs.add(normalizeDir(dir))
    if (event.rootChanged) {
      entry.rootChanged = true
      entry.dirs.add('')
    }
    if (entry.timer) return
    entry.timer = setTimeout(() => this.flushDirty(projectId), this.deps.dirtyMergeMs ?? DIRTY_MERGE_MS)
  }

  /** 订阅中的文件被外部改动：只给订阅了该文件的连接下发 `files.changed`。 */
  async onProjectFileExternalChange(event: ProjectFileExternalChangeEvent): Promise<void> {
    const projectId = projectIdOfPath(event.projectPath)
    if (!projectId) return
    const path = normalizeFile(event.relativePath)
    const targets = [...this.subscriptions.entries()].filter(([, sub]) => sub.projectId === projectId && sub.files.has(path))
    if (targets.length === 0) return
    if (!this.isPushEnabled(event.projectPath)) return

    const payload = await this.describeChangedFile(event.projectPath, path)
    const connections = this.deps.getConnections()
    if (!connections) return
    for (const [connectionId] of targets) {
      const connection = connections.find(connectionId)
      if (!connection) continue
      connections.sendTo(connection, 'files.changed', { projectId, path, ...payload }, 'project:files:read')
    }
  }

  private async describeChangedFile(projectPath: string, relativePath: string): Promise<{ rev: string; size: number; mtimeMs: number }> {
    try {
      const info = await stat(join(projectPath, relativePath))
      return { rev: `${Math.floor(info.mtimeMs)}:${info.size}`, size: info.size, mtimeMs: info.mtimeMs }
    } catch {
      // 文件在事件与 stat 之间被删/改名：显式告知客户端丢缓存，而不是让本地副本长期 stale。
      return { rev: 'gone', size: 0, mtimeMs: 0 }
    }
  }

  private hasSubscriberFor(projectId: string): boolean {
    for (const sub of this.subscriptions.values()) if (sub.projectId === projectId) return true
    return false
  }

  private dropPending(projectId: string): void {
    const entry = this.pending.get(projectId)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    this.pending.delete(projectId)
  }

  private flushDirty(projectId: string): void {
    const entry = this.pending.get(projectId)
    if (!entry) return
    this.pending.delete(projectId)
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }

    const connections = this.deps.getConnections()
    if (!connections) return
    const targets = [...this.subscriptions.entries()].filter(([, sub]) => sub.projectId === projectId)
    if (targets.length === 0) return

    for (const [connectionId, sub] of targets) {
      const connection = connections.find(connectionId)
      if (!connection) continue
      const hit = [...entry.dirs].filter((dir) => sub.dirs.has(dir))
      const rootChanged = entry.rootChanged && sub.dirs.has('')
      if (hit.length === 0 && !rootChanged) continue

      if (hit.length > MAX_DIRTY_DIRS_PER_EVENT) {
        // 目录太多说明「视口很宽 + 突发很密」：折叠成整体失效，客户端整树重取。
        connections.sendTo(connection, 'files.dirty', { projectId, dirs: [], rootChanged: true, dropped: hit.length }, 'project:files:read')
        continue
      }
      connections.sendTo(connection, 'files.dirty', { projectId, dirs: hit, rootChanged, dropped: 0 }, 'project:files:read')
    }
  }
}
