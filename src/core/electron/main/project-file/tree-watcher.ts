import * as fs from 'node:fs'
import type { ProjectFileExternalChangeEvent, ProjectTreeChangedEvent } from '../../../shared/types'
import { hasExcludedDirectorySegment, resolveRoot, toPosixRelativePath } from './shared'
import { getProjectFileExclusions, invalidateProjectFileListCache } from './tree-service'

/** 外部批量写入（git checkout、资源管理器拷贝）会连发事件，聚合成一个平稳窗口再通知 renderer。 */
const TREE_WATCH_DEBOUNCE_MS = 700

/**
 * 聚焦文件外部变更的防抖窗口：比结构刷新更短，让「文件在别处被改了」的提示更及时；
 * 同时足以把 git checkout、格式化器等连发合并成一次通知。
 */
const FOCUS_CHANGE_DEBOUNCE_MS = 300

/**
 * 自身保存的抑制窗口：renderer 经 writeProjectFile 落盘后，fs.watch 会回吐一个 change 事件。
 * 该窗口内命中同一文件的事件视为自写，不外发，避免「自己改的文件把自己提示一遍/清撤销栈」。
 */
const SELF_WRITE_SUPPRESS_MS = 1500

/**
 * renderer 卸载（路由离开 code 页）后监听器继续存活的宽限期，与代码树内存快照 TTL（5 分钟）对齐：
 * 窗口内重新 watch 复用句柄并补交攒下的变更；超时才真正关闭。
 */
const TREE_WATCH_GRACE_MS = 5 * 60_000

interface WatchEntry {
  watcher: fs.FSWatcher
  /** 防抖聚合窗口定时器。 */
  timer: NodeJS.Timeout | null
  /** refCount 归零后的宽限期定时器。 */
  graceTimer: NodeJS.Timeout | null
  directories: Set<string>
  rootChanged: boolean
  /** refCount 为 0（无 renderer 订阅者）期间累积的结构变更，下次 watch 时补交。 */
  pendingDirectories: Set<string>
  pendingRootChanged: boolean
  /**
   * 来源拆分后的引用计数：桌面 code 页（renderer）与远程订阅（remote，手机文件浏览）。
   * 任一来源归零都不立即释放，仍走 TREE_WATCH_GRACE_MS 宽限期。
   */
  rendererRefs: number
  remoteRefs: number
  /** 远程来源最近一次挂/切的时间，用于总条目超上限时淘汰最旧的远程条目。 */
  lastRemoteAt: number
  /**
   * 当前编辑器聚焦的文件（posix 相对路径）；null 表示无聚焦文件。
   * 只在该文件被外部改动时发内容变更事件，避免构建产物/日志写入形成噪音。
   */
  focusRelativePath: string | null
  /**
   * renderer 额外关注的内容变更文件（posix 相对路径 → 引用计数）：
   * 一个 .yscene 场景要同时感知入口清单和它引用的多个 SVG 模块，单文件 focus 覆盖不了。
   */
  tracked: Map<string, number>
  /** 内容变更通知的防抖定时器，按文件独立：同批多文件改动不应互相吞事件。 */
  contentTimers: Map<string, NodeJS.Timeout>
  /** 近期由本应用 writeProjectFile 写入的文件 → 写入时刻，用于抑制自写回吐的事件。 */
  selfWrites: Map<string, number>
}

/** 与 renderer 传参口径一致：trim + 反斜杠转正斜杠 + 去掉冗余前导 ./ 与 /。 */
function normalizeFocusRelativePath(value: string | null | undefined): string | null {
  const normalized = toPosixRelativePath((value ?? '').trim())
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
  return normalized || null
}

/**
 * 项目文件监听的轻量实现：每个项目一个递归 fs.watch（Windows/macOS 原生支持，
 * 单目录句柄），采集两类信号——
 * 1. rename（增删/重命名）折算成受影响的父目录集合，防抖后通知 renderer 做增量刷新；
 * 2. 关注文件（renderer 声明的当前打开文件 + trackFiles 登记的场景模块）的 change 事件，
 *    按文件防抖后单独通知，供 renderer 做外部变更提示/重载，替代 renderer 侧的 mtime 轮询。
 * 失败（WSL 9P、权限）静默降级，由 renderer 现有低频轮询兜底。
 */
/**
 * 监听来源：renderer = 桌面 code 页；remote = 局域网远程文件浏览（手机订阅）。
 *
 * 拆分的原因：手机可能在**另一个项目**上订阅文件变更，而桌面单窗口同一时刻只在看一个项目。
 * 旧实现「挂新项目就释放其它所有条目」会让两边互相踢掉，因此按来源分别计数，
 * 并且只允许 renderer 与 remote 各自收敛：新增 renderer 监听只释放纯 renderer 条目。
 */
export type TreeWatchSource = 'renderer' | 'remote'

/** 总条目上限：1 个桌面项目 + 2 个远程项目，保证句柄占用有界。 */
const MAX_WATCH_ENTRIES = 3

export class ProjectTreeWatcher {
  private readonly entries = new Map<string, WatchEntry>()

  private refsOf(entry: WatchEntry): number {
    return entry.rendererRefs + entry.remoteRefs
  }

  constructor(
    private readonly onChanged: (event: ProjectTreeChangedEvent) => void,
    private readonly onExternalFileChange: (event: ProjectFileExternalChangeEvent) => void = () => {},
  ) {}

  /**
   * 幂等挂监听，同路径重复调用只增引用计数；宽限期内复用句柄并补交断档期间的变更。
   *
   * - `source: 'renderer'`（默认）：桌面 code 页。新挂一个项目时只释放**纯 renderer** 条目，
   *   保持「同一时刻只盯一个桌面项目」的既有性能约定，但不影响手机订阅。
   * - `source: 'remote'`：手机文件浏览。总条目数达上限时淘汰最旧的纯远程条目。
   */
  watch(projectPath: string, source: TreeWatchSource = 'renderer'): void {
    const key = projectPath.trim()
    if (!key) return
    const existing = this.entries.get(key)
    if (existing) {
      if (source === 'renderer') existing.rendererRefs += 1
      else {
        existing.remoteRefs += 1
        existing.lastRemoteAt = Date.now()
      }
      if (existing.graceTimer) {
        clearTimeout(existing.graceTimer)
        existing.graceTimer = null
      }
      this.deliverPending(key, existing)
      return
    }
    if (source === 'renderer') {
      for (const [otherKey, other] of Array.from(this.entries.entries())) {
        if (otherKey !== key && other.remoteRefs === 0) this.release(otherKey)
      }
    } else if (this.entries.size >= MAX_WATCH_ENTRIES) {
      const victim = Array.from(this.entries.entries())
        .filter(([, entry]) => entry.remoteRefs > 0 && entry.rendererRefs === 0)
        .sort((a, b) => a[1].lastRemoteAt - b[1].lastRemoteAt)[0]
      if (victim) this.release(victim[0])
    }
    try {
      const watcher = fs.watch(key, { recursive: true }, (eventType, filename) => {
        this.handleEvent(key, eventType, filename)
      })
      watcher.on('error', () => this.release(key))
      this.entries.set(key, {
        watcher,
        timer: null,
        graceTimer: null,
        directories: new Set(),
        rootChanged: false,
        pendingDirectories: new Set(),
        pendingRootChanged: false,
        rendererRefs: source === 'renderer' ? 1 : 0,
        remoteRefs: source === 'remote' ? 1 : 0,
        lastRemoteAt: source === 'remote' ? Date.now() : 0,
        focusRelativePath: null,
        tracked: new Map(),
        contentTimers: new Map(),
        selfWrites: new Map(),
      })
    } catch (error) {
      // 监听是 best-effort：失败时保持现状（TTL 兜底），不影响树的其他链路。留日志便于排查「没监听上」。
      console.warn(`[project-tree] fs.watch failed for ${key}:`, error)
    }
  }

  /** 退订：只递减对应来源的计数；两路都归零后进入宽限期，超时才真正关句柄。 */
  unwatch(projectPath: string, source: TreeWatchSource = 'renderer'): void {
    const key = projectPath.trim()
    const entry = this.entries.get(key)
    if (!entry) return
    if (source === 'renderer') entry.rendererRefs = Math.max(0, entry.rendererRefs - 1)
    else entry.remoteRefs = Math.max(0, entry.remoteRefs - 1)
    if (this.refsOf(entry) > 0) return
    // 宽限期：路由往返（如需求页）不应断监听；窗口内重新 watch 复用句柄并补交变更，超时才释放。
    if (entry.graceTimer) clearTimeout(entry.graceTimer)
    entry.graceTimer = setTimeout(() => this.release(key), TREE_WATCH_GRACE_MS)
  }

  stopAll(): void {
    for (const key of Array.from(this.entries.keys())) this.release(key)
  }

  /**
   * 登记/清除当前编辑器聚焦的文件。传 null 清除。
   * 聚焦切换不重置已有 watcher，只改 entry 上的匹配目标与待触发定时器。
   */
  setFocus(projectPath: string, relativePath: string | null): void {
    const key = projectPath.trim()
    if (!key) return
    const entry = this.entries.get(key)
    if (!entry) return
    const next = normalizeFocusRelativePath(relativePath)
    if (entry.focusRelativePath === next) return
    const previous = entry.focusRelativePath
    entry.focusRelativePath = next
    // 切文件时丢弃上一文件攒下的待触发通知，避免延迟到定时器里的旧事件落到新文件上；
    // 若该文件同时被 trackFiles 关注（如场景模块），则保留它的通知。
    if (previous && previous !== next && !entry.tracked.has(previous)) {
      this.cancelContentNotify(entry, previous)
    }
  }

  /**
   * 批量登记「内容变更我也要感知」的文件（引用计数）：一个场景入口 + 它引用的多个模块
   * 需要同时监听，而 focus 只有一个位置。与 focus 共用同一条外部变更通知链路和抑制语义。
   */
  trackFiles(projectPath: string, relativePaths: readonly string[]): void {
    const key = projectPath.trim()
    if (!key) return
    const entry = this.entries.get(key)
    if (!entry) return
    for (const raw of relativePaths) {
      const normalized = normalizeFocusRelativePath(raw)
      if (!normalized) continue
      entry.tracked.set(normalized, (entry.tracked.get(normalized) ?? 0) + 1)
    }
  }

  /** 释放 trackFiles 的引用；计数归零后该文件不再产生内容变更事件。 */
  untrackFiles(projectPath: string, relativePaths: readonly string[]): void {
    const key = projectPath.trim()
    if (!key) return
    const entry = this.entries.get(key)
    if (!entry) return
    for (const raw of relativePaths) {
      const normalized = normalizeFocusRelativePath(raw)
      if (!normalized) continue
      const nextCount = (entry.tracked.get(normalized) ?? 0) - 1
      if (nextCount > 0) entry.tracked.set(normalized, nextCount)
      else {
        entry.tracked.delete(normalized)
        if (entry.focusRelativePath !== normalized) this.cancelContentNotify(entry, normalized)
      }
    }
  }

  private isContentWatched(entry: WatchEntry, relativePath: string): boolean {
    return entry.focusRelativePath === relativePath || entry.tracked.has(relativePath)
  }

  private cancelContentNotify(entry: WatchEntry, relativePath: string): void {
    const timer = entry.contentTimers.get(relativePath)
    if (!timer) return
    clearTimeout(timer)
    entry.contentTimers.delete(relativePath)
  }

  /**
   * 标记一次「本应用自己写入」：随后的 fs.watch 回吐事件在抑制窗口内命中同文件时不外发，
   * 避免保存动作触发外部变更提示或以基线重置的名义清空撤销栈。
   */
  noteSelfWrite(projectPath: string, relativePath: string | null): void {
    const key = projectPath.trim()
    if (!key) return
    const entry = this.entries.get(key)
    if (!entry) return
    const normalized = normalizeFocusRelativePath(relativePath)
    if (!normalized) return
    const now = Date.now()
    entry.selfWrites.set(normalized, now)
    // 顺带清理过期记录，Map 只保留抑制窗口内的条目。
    for (const [path, at] of entry.selfWrites) {
      if (now - at > SELF_WRITE_SUPPRESS_MS) entry.selfWrites.delete(path)
    }
  }

  private isSelfWrite(entry: WatchEntry, relativePath: string): boolean {
    const at = entry.selfWrites.get(relativePath)
    if (at === undefined) return false
    if (Date.now() - at > SELF_WRITE_SUPPRESS_MS) {
      entry.selfWrites.delete(relativePath)
      return false
    }
    return true
  }

  private scheduleContentNotify(key: string, entry: WatchEntry, relativePath: string): void {
    // 无订阅者（宽限期）时不发事件：renderer 重挂时会主动核对一次，无需欠账。
    if (this.refsOf(entry) <= 0) return
    this.cancelContentNotify(entry, relativePath)
    entry.contentTimers.set(
      relativePath,
      setTimeout(() => {
        entry.contentTimers.delete(relativePath)
        const current = this.entries.get(key)
        // 定时器到点时关注关系可能已解除（切文件/卸载场景）；只在仍关注同一文件时才通知。
        if (!current || current !== entry || !this.isContentWatched(current, relativePath)) return
        // 抑制判定放在防抖到点时：自写标记已过窗的后续变更（如保存后格式化器接着改）仍能通知。
        if (this.isSelfWrite(current, relativePath)) return
        try {
          this.onExternalFileChange({ projectPath: key, relativePath })
        } catch {
          /* listener failure must not break the watcher */
        }
      }, FOCUS_CHANGE_DEBOUNCE_MS),
    )
  }

  private release(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    for (const timer of entry.contentTimers.values()) clearTimeout(timer)
    entry.contentTimers.clear()
    if (entry.graceTimer) clearTimeout(entry.graceTimer)
    try {
      entry.watcher.close()
    } catch {
      /* already gone */
    }
    this.entries.delete(key)
  }

  private handleEvent(key: string, eventType: string, filename: string | null): void {
    const entry = this.entries.get(key)
    if (!entry) return
    if (!filename) {
      entry.rootChanged = true
      this.scheduleNotify(key)
      return
    }
    const segments = toPosixRelativePath(filename).split('/').filter(Boolean)
    if (segments.length === 0) return
    // 排除判定按项目合并（含项目级 include/exclude）：被排除目录内的变更不触发树刷新。
    if (hasExcludedDirectorySegment(segments.join('/'), getProjectFileExclusions(key))) return

    // 关注文件（聚焦 + trackFiles）的内容改写：不参与目录结构刷新，但单独走外部变更通知链路。
    // rename 命中关注文件（被删除/改名）同样通知，由 renderer 侧 stat 比对判定后果。
    const relativePath = segments.join('/')
    if (this.isContentWatched(entry, relativePath) && (eventType === 'change' || eventType === 'rename')) {
      this.scheduleContentNotify(key, entry, relativePath)
    }

    // 树只关心形状变化；非 rename 的内容改写不改变目录结构。
    if (eventType !== 'rename') return
    if (segments.length === 1) entry.rootChanged = true
    else entry.directories.add(segments.slice(0, -1).join('/'))
    this.scheduleNotify(key)
  }

  private scheduleNotify(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      entry.timer = null
      this.flush(key, entry)
    }, TREE_WATCH_DEBOUNCE_MS)
  }

  private flush(key: string, entry: WatchEntry): void {
    if (!this.entries.has(key)) return
    const rootChanged = entry.rootChanged
    const directories = Array.from(entry.directories)
    entry.rootChanged = false
    entry.directories.clear()
    if (!rootChanged && directories.length === 0) return
    // 结构已变，主进程文件清单缓存过期：让文件/目录搜索下次重新扫描。
    void resolveRoot(key)
      .then((rootRealPath) => invalidateProjectFileListCache(rootRealPath))
      .catch(() => {
        /* 路径已不可用：缓存会随 TTL 自然过期 */
      })
    if (this.refsOf(entry) > 0) {
      this.notify(key, rootChanged, directories)
      return
    }
    // 无订阅者（宽限期）：先欠着，watch 时补交。
    entry.pendingRootChanged ||= rootChanged
    for (const directoryRelativePath of directories) entry.pendingDirectories.add(directoryRelativePath)
  }

  private deliverPending(key: string, entry: WatchEntry): void {
    const rootChanged = entry.pendingRootChanged
    const directories = Array.from(entry.pendingDirectories)
    entry.pendingRootChanged = false
    entry.pendingDirectories.clear()
    if (!rootChanged && directories.length === 0) return
    this.notify(key, rootChanged, directories)
  }

  private notify(key: string, rootChanged: boolean, directories: string[]): void {
    try {
      this.onChanged({ projectPath: key, rootChanged, directories })
    } catch {
      /* listener failure must not break the watcher */
    }
  }
}
