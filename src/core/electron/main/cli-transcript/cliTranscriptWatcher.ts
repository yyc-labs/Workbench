import * as fs from 'fs'
import * as path from 'path'
import type { CliTranscriptMessage, CliTranscriptRoot } from '../../../shared/cliTranscript'
import { CliTranscriptStore, isSubagentTranscriptPath } from './cliTranscriptStore'

const WATCH_DEBOUNCE_MS = 500
const DEFAULT_POLL_INTERVAL_MS = 30_000

/**
 * 监听配置的 transcript 根目录，发现 *.jsonl 后交给 store 增量消费。
 * 复用 TranscriptFilesWatcher 的经验：忽略 ~ / . 临时文件，watch 失败 best-effort，
 * 低频轮询兜底 fs.watch 漏事件（网络盘 / 编辑器 rename）。
 */
export class CliTranscriptWatcher {
  private readonly watchers = new Map<string, fs.FSWatcher>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private pollTimer: NodeJS.Timeout | undefined
  private disposed = false
  private started = false

  constructor(
    private readonly store: CliTranscriptStore,
    private readonly roots: CliTranscriptRoot[],
    private readonly pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    /** 由 Service 注入：把增量交给远程网关扇出；本地索引更新与这个回调完全解耦。 */
    private readonly onMessages?: (sessionId: string, messages: CliTranscriptMessage[]) => void,
  ) {}

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    for (const root of this.roots) this.attachRoot(root)
    this.pollTimer = setInterval(() => this.scanAll(), this.pollIntervalMs)
    // 首次全量扫描只建会话索引，不把历史消息当增量回吐给订阅者。
    this.scanAll(false)
  }

  private expandHome(p: string): string {
    if (p === '~') return process.env.USERPROFILE ?? process.env.HOME ?? '~'
    if (p.startsWith('~/') || p.startsWith('~\\')) {
      const home = process.env.USERPROFILE ?? process.env.HOME ?? '~'
      return path.join(home, p.slice(2))
    }
    return p
  }

  private attachRoot(root: CliTranscriptRoot): void {
    const dir = this.expandHome(root.path)
    if (this.watchers.has(dir)) return
    try {
      if (!fs.existsSync(dir)) return
      const watcher = fs.watch(dir, { recursive: true }, (_event, fileName) => {
        if (!fileName) return
        if (/^[.~]/.test(fileName)) return
        this.schedule(dir)
      })
      watcher.on('error', () => {
        try {
          watcher.close()
        } catch {
          /* ignore */
        }
        this.watchers.delete(dir)
      })
      this.watchers.set(dir, watcher)
    } catch {
      // 监听失败 best-effort，靠轮询兜底。
    }
  }

  private schedule(dir: string): void {
    const existing = this.timers.get(dir)
    if (existing) clearTimeout(existing)
    this.timers.set(
      dir,
      setTimeout(() => {
        this.timers.delete(dir)
        this.scanDir(dir)
      }, WATCH_DEBOUNCE_MS),
    )
  }

  /** 扫一个根目录，登记新文件并增量消费。 */
  private scanDir(dir: string): void {
    if (this.disposed) return
    let entries: string[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => e.name)
    } catch {
      return
    }
    for (const name of entries) {
      if (!name.endsWith('.jsonl')) continue
      // 按根目录反推 agentKind（roots 已配置）。
      const root = this.roots.find((r) => this.expandHome(r.path) === dir)
      if (!root) continue
      const full = path.join(dir, name)
      if (isSubagentTranscriptPath(full)) continue
      try {
        if (!fs.statSync(full).isFile()) continue
      } catch {
        continue
      }
      this.store.registerFile(root.kind, full)
      this.store.consumeFile(full, this.onMessages)
    }
  }

  /**
   * 递归扫（Codex 的 sessions/YYYY/MM/DD/ 是多层；fs.watch recursive 在部分平台不可靠）。
   * 这里对每层的子目录也做登记。emit=false 用于首次全量建索引：只更新会话索引/游标，不回吐历史消息。
   */
  private scanAll(emit = true): void {
    if (this.disposed) return
    for (const root of this.roots) {
      const dir = this.expandHome(root.path)
      this.walk(dir, root, 0, emit)
      this.attachRoot(root)
    }
    this.store.saveCursors()
  }

  private walk(dir: string, root: CliTranscriptRoot, depth: number, emit: boolean): void {
    if (depth > 4) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('~')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // 整个子代理目录树都不是独立会话，直接在目录层剪枝。
        if (entry.name.toLowerCase() === 'subagents') continue
        this.walk(full, root, depth + 1, emit)
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (isSubagentTranscriptPath(full)) continue
        this.store.registerFile(root.kind, full)
        this.store.consumeFile(full, emit ? this.onMessages : undefined)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.pollTimer) clearInterval(this.pollTimer)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close()
      } catch {
        /* ignore */
      }
    }
    this.watchers.clear()
    if (this.started) this.store.saveCursors()
  }
}
