/**
 * 会话元数据持久化（docs/reference/agent-runtime-architecture.md §6.4）。
 *
 * 每个会话目录写 `meta.json`（原始 ref / 标题 / 状态 / 能力 / cwd 等），让 ACP 会话
 * 在进程重启后仍能出现在会话列表；正文仍以 events.jsonl 为准，打开时本地回放。
 * 写入按 ref 串行 + 防抖，避免流式输出期间每个事件都落一次盘。
 */
import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { conservativeCapabilities } from '../../../../shared/agentRuntime/capabilities'
import { normalizeSessionRef, sessionRefKey, sessionStoragePath } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentAuthState, AgentConnectionStatus, AgentSessionMeta, AgentSessionRef, AgentSessionState, AgentTurnState } from '../../../../shared/agentRuntime/types'

export interface SessionMetaStoreOptions {
  rootDir: string
  /** 流式期间的合并写入间隔，默认 400ms。 */
  debounceMs?: number
}

interface PendingMeta {
  meta: AgentSessionMeta
  timer: ReturnType<typeof setTimeout> | null
}

const DEFAULT_DEBOUNCE_MS = 400
const SESSION_STATES = new Set<AgentSessionState>(['active', 'archived', 'closed'])
const CONNECTION_STATES = new Set<AgentConnectionStatus>(['starting', 'authenticating', 'ready', 'disconnected', 'failed'])
const AUTH_STATES = new Set<AgentAuthState>(['unknown', 'required', 'authenticating', 'authenticated', 'failed'])
const TURN_STATUSES = new Set(['idle', 'queued', 'running', 'waiting-approval', 'completed', 'failed', 'cancelled'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeRef(value: unknown): AgentSessionRef | null {
  if (!isRecord(value)) return null
  if (typeof value.agentId !== 'string' || !value.agentId.trim()) return null
  if (typeof value.connectionId !== 'string' || !value.connectionId.trim()) return null
  if (typeof value.sessionId !== 'string' || !value.sessionId.trim()) return null
  const projectId = typeof value.projectId === 'string' && value.projectId.trim() ? value.projectId : null
  try {
    return normalizeSessionRef({ agentId: value.agentId, connectionId: value.connectionId, projectId, sessionId: value.sessionId })
  } catch {
    return null
  }
}

/** 宽松校验：坏字段回落默认值，只有 ref 非法才判定不可恢复。 */
export function normalizePersistedSessionMeta(value: unknown): AgentSessionMeta | null {
  if (!isRecord(value)) return null
  const ref = normalizeRef(value.ref)
  if (!ref) return null
  const parent = value.parent === undefined ? undefined : (normalizeRef(value.parent) ?? undefined)
  const state = typeof value.state === 'string' && SESSION_STATES.has(value.state as AgentSessionState) ? (value.state as AgentSessionState) : 'active'
  const connection = typeof value.connection === 'string' && CONNECTION_STATES.has(value.connection as AgentConnectionStatus) ? (value.connection as AgentConnectionStatus) : 'disconnected'
  const auth = typeof value.auth === 'string' && AUTH_STATES.has(value.auth as AgentAuthState) ? (value.auth as AgentAuthState) : 'unknown'
  const turn = isRecord(value.turn) && typeof value.turn.status === 'string' && TURN_STATUSES.has(value.turn.status) ? (value.turn as AgentTurnState) : ({ status: 'idle' } as AgentTurnState)
  const capabilities = isRecord(value.capabilities) ? (value.capabilities as unknown as AgentSessionMeta['capabilities']) : conservativeCapabilities('acp')
  const createdAt = typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? value.createdAt : Date.now()
  const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt
  const children = Array.isArray(value.children) ? value.children.flatMap((item) => normalizeRef(item) ?? []) : []
  return {
    ref,
    ...(parent ? { parent } : {}),
    title: typeof value.title === 'string' && value.title.trim() ? value.title : ref.sessionId,
    state,
    connection,
    auth,
    turn,
    capabilities,
    ...(typeof value.cwd === 'string' && value.cwd ? { cwd: value.cwd } : {}),
    createdAt,
    updatedAt,
    children,
    ...(typeof value.mode === 'string' && value.mode ? { mode: value.mode } : {}),
    ...(value.titleLocked === true ? { titleLocked: true } : {}),
    ...(Array.isArray(value.availableModes) ? { availableModes: value.availableModes as NonNullable<AgentSessionMeta['availableModes']> } : {}),
    ...(typeof value.model === 'string' && value.model ? { model: value.model } : {}),
    ...(Array.isArray(value.availableModels) ? { availableModels: value.availableModels as NonNullable<AgentSessionMeta['availableModels']> } : {}),
    ...(Array.isArray(value.configOptions) ? { configOptions: value.configOptions as NonNullable<AgentSessionMeta['configOptions']> } : {}),
    ...(isRecord(value.nativeThread) ? { nativeThread: value.nativeThread as unknown as NonNullable<AgentSessionMeta['nativeThread']> } : {}),
  }
}

export class SessionMetaStore {
  private readonly rootDir: string
  private readonly debounceMs: number
  private readonly pending = new Map<string, PendingMeta>()
  private readonly writes = new Map<string, Promise<void>>()

  constructor(options: SessionMetaStoreOptions) {
    this.rootDir = options.rootDir
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? DEFAULT_DEBOUNCE_MS))
  }

  private metaPath(ref: AgentSessionRef): string {
    return join(this.rootDir, sessionStoragePath(ref), 'meta.json')
  }

  /** 流式期间用防抖合并；会话创建 / 轮次结束等关键节点传 immediate 直接落盘。 */
  save(meta: AgentSessionMeta, options: { immediate?: boolean } = {}): void {
    let key: string
    try {
      key = sessionRefKey(meta.ref)
    } catch {
      return
    }
    const existing = this.pending.get(key)
    if (existing?.timer) clearTimeout(existing.timer)
    if (options.immediate || this.debounceMs === 0) {
      this.pending.delete(key)
      this.enqueueWrite(meta)
      return
    }
    const timer = setTimeout(() => {
      const current = this.pending.get(key)
      if (!current) return
      this.pending.delete(key)
      this.enqueueWrite(current.meta)
    }, this.debounceMs)
    timer.unref?.()
    this.pending.set(key, { meta, timer })
  }

  private enqueueWrite(meta: AgentSessionMeta): Promise<void> {
    const key = sessionRefKey(meta.ref)
    const previous = this.writes.get(key) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(() => this.write(meta))
      .catch(() => undefined)
    this.writes.set(key, next)
    void next.finally(() => {
      if (this.writes.get(key) === next) this.writes.delete(key)
    })
    return next
  }

  private async write(meta: AgentSessionMeta): Promise<void> {
    const path = this.metaPath(meta.ref)
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    await writeFile(tmp, JSON.stringify(meta), 'utf8')
    await rename(tmp, path)
  }

  /** 把防抖中的元数据立即落盘，并等待进行中的写入；dispose 前调用，避免退出丢最后状态。 */
  async flush(ref?: AgentSessionRef): Promise<void> {
    if (ref) {
      let key: string
      try {
        key = sessionRefKey(ref)
      } catch {
        return
      }
      const pending = this.pending.get(key)
      if (pending) {
        if (pending.timer) clearTimeout(pending.timer)
        this.pending.delete(key)
        await this.enqueueWrite(pending.meta)
      }
      await this.writes.get(key)
      return
    }
    const waits: Promise<void>[] = []
    for (const [key, pending] of [...this.pending]) {
      if (pending.timer) clearTimeout(pending.timer)
      this.pending.delete(key)
      waits.push(this.enqueueWrite(pending.meta))
    }
    waits.push(...this.writes.values())
    await Promise.allSettled(waits)
  }

  async read(ref: AgentSessionRef): Promise<AgentSessionMeta | null> {
    let key: string
    try {
      key = sessionRefKey(ref)
    } catch {
      return null
    }
    const pending = this.pending.get(key)
    if (pending) return pending.meta
    try {
      return normalizePersistedSessionMeta(JSON.parse(await readFile(this.metaPath(ref), 'utf8')))
    } catch {
      return null
    }
  }

  /** 扫描根目录下全部 meta.json；坏文件跳过，不阻塞启动。 */
  async list(): Promise<AgentSessionMeta[]> {
    const metas = new Map<string, AgentSessionMeta>()
    for (const pending of this.pending.values()) {
      try {
        metas.set(sessionRefKey(pending.meta.ref), pending.meta)
      } catch {
        /* 非法 ref 跳过 */
      }
    }
    let agentDirs: string[]
    try {
      agentDirs = (await readdir(this.rootDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return [...metas.values()]
    }
    for (const agentDir of agentDirs) {
      await this.collectDir(join(this.rootDir, agentDir), metas, 2)
    }
    return [...metas.values()]
  }

  /**
   * 升级前只有 events.jsonl、没有 meta.json 的 ACP 会话：从首条事件反推 ref 与时间，
   * 生成最小元数据并回填 meta.json。原生 / transcript 有各自 Repository，不在这里造条目。
   */
  private async synthesizeFromEvents(dir: string): Promise<AgentSessionMeta | null> {
    const eventsPath = join(dir, 'events.jsonl')
    let info: Awaited<ReturnType<typeof stat>>
    try {
      info = await stat(eventsPath)
    } catch {
      return null
    }
    let firstLine = ''
    try {
      const handle = await open(eventsPath, 'r')
      try {
        const buffer = Buffer.alloc(8192)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        firstLine = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0] ?? ''
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(firstLine)
    } catch {
      return null
    }
    if (!isRecord(parsed) || parsed.source !== 'acp') return null
    const ref = normalizeRef(parsed.sessionRef)
    if (!ref) return null
    const receivedAt = typeof parsed.receivedAt === 'number' ? parsed.receivedAt : info.mtimeMs
    const meta: AgentSessionMeta = {
      ref,
      title: ref.sessionId,
      state: 'active',
      connection: 'disconnected',
      auth: 'unknown',
      turn: { status: 'idle' },
      capabilities: conservativeCapabilities('acp'),
      createdAt: receivedAt,
      updatedAt: Math.max(receivedAt, info.mtimeMs),
      children: [],
    }
    // 回填后下次启动直接读 meta.json；打开会话回放事件时会补真实标题 / 状态。
    await this.enqueueWrite(meta)
    return meta
  }

  /** 当前目录有 meta.json 就收录；缺失时尝试从 events.jsonl 回填。再按深度继续向下。 */
  private async collectDir(dir: string, metas: Map<string, AgentSessionMeta>, depth: number): Promise<void> {
    let meta: AgentSessionMeta | null = null
    try {
      meta = normalizePersistedSessionMeta(JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')))
    } catch {
      /* 没有 meta.json 或损坏：尝试从事件回填 */
    }
    if (meta) {
      metas.set(sessionRefKey(meta.ref), meta)
    } else {
      const synthesized = await this.synthesizeFromEvents(dir)
      if (synthesized) metas.set(sessionRefKey(synthesized.ref), synthesized)
    }
    if (depth <= 0) return
    try {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        await this.collectDir(join(dir, entry.name), metas, depth - 1)
      }
    } catch {
      /* 目录不可读：跳过 */
    }
  }
}
