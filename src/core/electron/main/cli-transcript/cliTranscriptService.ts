import * as path from 'path'
import type { CliTranscriptMessage, CliTranscriptRoot, CliTranscriptSession } from '../../../shared/cliTranscript'
import { DEFAULT_CLI_TRANSCRIPT_ROOTS } from '../../../shared/cliTranscript'
import type { AgentHookEnvelope } from '../../../shared/types'
import { listTranscriptImportProjects } from '../transcript/transcriptImportProjects'
import { findTranscriptImportProject } from '../transcript/transcriptPathMatch'
import { attributionFromHook } from './cliHookAttribution'
import { CliTranscriptStore } from './cliTranscriptStore'
import { CliTranscriptWatcher } from './cliTranscriptWatcher'

/** 手机端只读最近 7 天的 CLI 会话正文，更早的由本地缓存/清理策略管理。 */
export const CLI_HISTORY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** 新增消息扇出口：由远程网关装配后挂上，本地索引更新不依赖它是否挂接。 */
export type CliMessageSink = (sessionId: string, messages: CliTranscriptMessage[]) => void

/**
 * CLI Agent transcript 服务：组合增量监听 + Hook 归属 + 只读查询接口。
 * 由 app-services 装配；remote-command-router 调 listSessions/getSessionHistory 下发给手机。
 */
export class CliTranscriptService {
  private readonly store: CliTranscriptStore
  private readonly watcher: CliTranscriptWatcher
  private readonly now: () => number
  private useHookAttribution = true
  private messageSink: CliMessageSink | null = null
  private enabled = false
  private watcherStarted = false

  constructor(options: {
    cursorPath: string
    roots?: CliTranscriptRoot[]
    pollIntervalMs?: number
    useHookAttribution?: boolean
    now?: () => number
    onMessages?: CliMessageSink
  }) {
    this.now = options.now ?? Date.now
    this.store = new CliTranscriptStore(options.cursorPath)
    this.useHookAttribution = options.useHookAttribution ?? true
    this.messageSink = options.onMessages ?? null
    this.watcher = new CliTranscriptWatcher(this.store, options.roots ?? DEFAULT_CLI_TRANSCRIPT_ROOTS, options.pollIntervalMs, (sessionId, messages) => this.messageSink?.(sessionId, messages))
    this.backfillProjectIds()
  }

  /** 只标记启用；真正的扫描/监听推迟到首次查询（进入会话/转录页）时才启动。 */
  start(): void {
    this.enabled = true
  }

  private ensureWatcherStarted(): void {
    if (!this.enabled || this.watcherStarted) return
    this.watcherStarted = true
    this.watcher.start()
  }

  /**
   * 网关装配完成后再挂扇出：本 Service 要先于 RemoteGatewayService 创建（后者注入只读查询口径），
   * 因此不能在构造时拿到连接管理器。
   */
  setMessageSink(sink: CliMessageSink | null): void {
    this.messageSink = sink
  }

  /** 远程订阅先按会话 id 确认文件存在，再把该会话的增量绑定到正确的文件游标。 */
  findFileBySessionId(sessionId: string): string | null {
    this.ensureWatcherStarted()
    this.backfillProjectIds()
    return this.store.findFileBySessionId(sessionId)
  }

  getSessionMessageCount(sessionId: string): number {
    this.ensureWatcherStarted()
    return this.store.getSessionMessageCount(sessionId)
  }

  dispose(): void {
    this.watcher.dispose()
  }

  private mapCwdToProjectId = (cwd: string): string | undefined => {
    return findTranscriptImportProject(listTranscriptImportProjects(), cwd)?.projectId
  }

  /** 启动后把已有会话的 cwd 补上 projectId（未配 Hook 时的降级归类）。 */
  private backfillProjectIds(): void {
    for (const session of this.store.listSessions()) {
      if (!session.projectId && session.cwd) {
        const projectId = this.mapCwdToProjectId(session.cwd)
        if (projectId) this.store.attachProjectId(session.sessionId, projectId)
      }
    }
  }

  /** 消费 Hook 事件建立"项目→当前会话"归属。 */
  handleHookEvent(event: AgentHookEnvelope): void {
    if (!this.useHookAttribution) return
    const action = attributionFromHook(event, this.mapCwdToProjectId)
    if (!action) return
    if (action.type === 'start') {
      this.store.markCurrent(action.projectId, action.sessionId)
    } else {
      this.store.endCurrent(action.projectId, action.sessionId)
    }
  }

  /** 查询接口：手机当前项目上下文用 projectId 过滤。 */
  listSessions(projectId?: string): CliTranscriptSession[] {
    this.ensureWatcherStarted()
    this.backfillProjectIds()
    return this.store.listSessions(projectId)
  }

  getSessionHistory(sessionId: string, before?: number, limit = 100): CliTranscriptMessage[] {
    this.ensureWatcherStarted()
    // 服务端先按 7 天截断：手机只回看最近一周，避免把更早的消息也塞进分页。
    const now = this.now()
    const cutoff = now - CLI_HISTORY_RETENTION_MS
    const safeLimit = Math.min(Math.max(limit, 1), 200)
    const effectiveBefore = before === undefined ? now + 1 : before
    // 多取一些再过滤，保证过滤掉超 7 天的消息后仍够凑满一页。
    const candidates = this.store.getSessionHistory(sessionId, effectiveBefore, 500)
    return candidates.filter((message) => message.at >= cutoff).slice(-safeLimit)
  }
}
