import { type PairingPayload, parsePairingPayload, type RemoteEvent } from 'workbench-remote-protocol'
import { create } from 'zustand'
import { createUuid } from '../lib/uuid'
import { createLocalStore } from '../services/local-store'
import type { CachedMessage, CachedThread, LocalStore, StoreStats } from '../services/local-store/types'
import { EMPTY_STATS } from '../services/local-store/types'
import { type ClientStatusInfo, RemoteCallError, RemoteClient, type SavedHostLink } from '../services/remote-client/client'
import { lastLink, loadLinks, markLastLink, removeLink, saveLink } from '../services/remote-client/links'

export type RemoteThread = {
  id: string
  projectId: string
  projectPath?: string
  title: string
  status: string
  createdAt?: number
  updatedAt: number
  lastRunId?: string
  runCount?: number
  changeCount?: number
  modelName?: string
  archivedAt?: number | null
  pendingApprovalCount?: number
}

export type RemoteProject = {
  id: string
  name: string
  path: string
  color?: string
}

export type ApprovalContextView = {
  projectId?: string
  runId?: string
  threadId?: string
  fileOperation?: 'write' | 'delete'
  permanent?: boolean
}

export type ApprovalView = {
  id: string
  kind: string
  command: string
  cwd: string
  createdAt: number
  danger?: boolean
  context?: ApprovalContextView
  questions?: Array<{ question: string; options: string[]; multiple?: boolean }>
  timeoutSec?: number
  shell?: string
}

export type ToolView = {
  name: string
  status: string
  summary?: string
  target?: string
  detail?: string
  durationMs?: number
  errorCode?: string
}

export type ChatMessage = {
  id: string
  runId: string
  role: string
  content: string
  reasoning: string | null
  tool: ToolView | null
  createdAt: number
}

export type PairingView = {
  requestId: string
  code: string
  deviceName: string
  expiresAt: number
}

type ResolvedApproval = { id: string; approved: boolean; at: number }

type AppState = {
  initialized: boolean
  status: ClientStatusInfo
  link: SavedHostLink | null
  links: SavedHostLink[]
  hostName: string
  scopes: string[]
  pairing: PairingView | null
  threads: RemoteThread[]
  projects: RemoteProject[]
  approvals: ApprovalView[]
  resolvedApprovals: ResolvedApproval[]
  messagesByThread: Record<string, ChatMessage[]>
  deltas: Record<string, { content: string; reasoning?: string }>
  runThread: Record<string, string>
  activeRunByThread: Record<string, string>
  lastSeq: number
  syncBusy: boolean
  notice: string
  stats: StoreStats
  cacheBusy: boolean
  actions: {
    init: () => Promise<void>
    pairWithPayload: (raw: string) => Promise<SavedHostLink>
    scanPairingCode: () => Promise<string>
    connect: (link: SavedHostLink) => Promise<void>
    connectLast: () => Promise<void>
    disconnect: () => void
    forgetLink: (link: SavedHostLink) => void
    refreshAll: () => Promise<void>
    openThread: (projectId: string, threadId: string) => Promise<void>
    sendPrompt: (projectId: string, threadId: string | null, prompt: string) => Promise<string | null>
    steer: (projectId: string, runId: string, prompt: string) => Promise<boolean>
    cancelRun: (projectId: string, runId: string) => Promise<boolean>
    respondApproval: (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => Promise<boolean>
    acknowledgePairing: () => void
    clearNotice: () => void
    clearThreadCache: (projectId: string, threadId: string) => Promise<void>
    clearAllCache: () => Promise<void>
    refreshStats: () => Promise<void>
    compactCache: () => Promise<void>
  }
}

const client = new RemoteClient()
let store: LocalStore | null = null
let initPromise: Promise<void> | null = null
let eventUnsubscribe: (() => void) | null = null
let statusUnsubscribe: (() => void) | null = null

export const useAppStore = create<AppState>()((set, get) => {
  const applyEvent = (event: RemoteEvent) => applyRemoteEvent(event, set, get)

  const ensureSubscriptions = () => {
    if (!eventUnsubscribe) eventUnsubscribe = client.onEvent(applyEvent)
    if (!statusUnsubscribe) {
      statusUnsubscribe = client.onStatus((info) => {
        set({ status: info })
        if (info.status === 'ready') {
          void replayIfNeeded(set, get)
            .then(() => get().actions.refreshAll())
            .catch(() => undefined)
        }
      })
    }
  }

  const connectInternal = async (link: SavedHostLink) => {
    ensureSubscriptions()
    set({ link, notice: '' })
    await client.connect(link)
    markLastLink(link)
  }

  return {
    initialized: false,
    status: { status: 'disconnected' },
    link: null,
    links: [],
    hostName: '',
    scopes: [],
    pairing: null,
    threads: [],
    projects: [],
    approvals: [],
    resolvedApprovals: [],
    messagesByThread: {},
    deltas: {},
    runThread: {},
    activeRunByThread: {},
    lastSeq: 0,
    syncBusy: false,
    notice: '',
    stats: EMPTY_STATS,
    cacheBusy: false,
    actions: {
      init: async () => {
        if (get().initialized) return
        if (initPromise) return initPromise
        // StrictMode 会双调 effect：共享同一个 Promise，避免重复建连接。
        initPromise = (async () => {
          try {
            store = await createLocalStore()
          } catch {
            // 本地缓存不可用时仍然允许在线使用；只是离线查看与同步游标失效。
            store = null
          }
          ensureSubscriptions()
          const links = loadLinks()
          const saved = lastLink(links)
          set({ initialized: true, links, link: saved, stats: store ? await store.stats() : EMPTY_STATS })
          const cachedThreads = store ? await store.listThreads() : []
          if (cachedThreads.length > 0) {
            set({ threads: cachedThreads.map(cachedThreadToRemote) })
          }
          if (saved) {
            void connectInternal(saved).catch((error) => {
              set({ status: { status: 'error', errorCode: (error as { code?: string }).code, message: error instanceof Error ? error.message : String(error) } })
            })
          }
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return
            const current = get()
            if (current.status.status === 'disconnected' || current.status.status === 'error') {
              if (current.link) void current.actions.connect(current.link).catch(() => undefined)
            }
          })
        })()
        return initPromise
      },

      pairWithPayload: async (raw: string) => {
        const payload: PairingPayload | null = parsePairingPayload(raw)
        if (!payload) throw new Error('invalid_pairing_payload')
        if (payload.exp <= Date.now()) throw new Error('pairing_payload_expired')
        ensureSubscriptions()
        try {
          const existingDeviceId = get().link?.deviceId
          const link = await client.pair(payload, existingDeviceId)
          const links = saveLink(link)
          markLastLink(link)
          set({ link, links, pairing: null, hostName: link.hostId.slice(0, 8), status: { status: 'ready' } })
          await get().actions.refreshAll()
          return link
        } catch (error) {
          set({
            status: {
              status: 'error',
              errorCode: (error as { code?: string }).code,
              message: error instanceof Error ? error.message : String(error),
            },
          })
          throw error
        }
      },

      scanPairingCode: async () => {
        return await client.scanPairingQr()
      },

      connect: async (link: SavedHostLink) => {
        try {
          await connectInternal(link)
        } catch (error) {
          set({ status: { status: 'error', errorCode: (error as { code?: string }).code, message: error instanceof Error ? error.message : String(error) } })
          throw error
        }
      },

      connectLast: async () => {
        const link = get().link ?? lastLink(loadLinks())
        if (!link) return
        await get().actions.connect(link)
      },

      disconnect: () => {
        client.disconnect()
        set({ status: { status: 'disconnected' } })
      },

      forgetLink: (link: SavedHostLink) => {
        const links = removeLink(link)
        const stillSame = link.hostId === get().link?.hostId && link.deviceId === get().link?.deviceId
        if (stillSame) client.disconnect()
        set({ links, link: stillSame ? null : get().link })
      },

      refreshAll: async () => {
        if (get().status.status !== 'ready') return
        set({ syncBusy: true })
        try {
          const [projectsResult, threadsResult, approvalsResult] = await Promise.all([
            client.request('project.list', {}) as Promise<{ projects: RemoteProject[] }>,
            client.request('agent.threads.list', {}) as Promise<{ complete: boolean; threads: RemoteThread[] }>,
            client.request('approval.list', {}) as Promise<{ requests: ApprovalView[] }>,
          ])
          set({
            projects: projectsResult.projects ?? [],
            threads: sortThreads(threadsResult.threads ?? []),
            approvals: sortApprovals(approvalsResult.requests ?? []),
          })
          if (store) await store.upsertThreads((threadsResult.threads ?? []).map(remoteThreadToCached))
        } catch (error) {
          if (error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED') {
            set({ notice: 'PERMISSION_DENIED' })
          }
        } finally {
          set({ syncBusy: false })
        }
      },

      openThread: async (projectId: string, threadId: string) => {
        if (get().status.status !== 'ready') return
        const history = (await client.request('agent.threads.history', { projectId, threadId, messageLimit: 200 })) as {
          truncated: boolean
          runs: Array<{ summary: { id: string; projectId: string }; messages: MessageWire[]; journal?: unknown[] }>
        }
        const messages: ChatMessage[] = []
        for (const run of history.runs) {
          for (const message of run.messages) messages.push(toChatMessage(message, run.summary.id))
        }
        mergeMessages(set, get, threadId, messages)
        if (store) {
          await store.upsertMessages(messages.map((message) => toCachedMessage(message, projectId, threadId)))
          const streamId = client.streamId
          for (const run of history.runs) {
            await store.setSyncState({
              runId: run.summary.id,
              streamId,
              watermarkSeq: get().lastSeq,
              lastMessageId: messages[messages.length - 1]?.id ?? null,
              syncedAt: Date.now(),
            })
          }
        }
        if (history.truncated) set({ notice: 'HISTORY_TRUNCATED' })
      },

      sendPrompt: async (projectId: string, threadId: string | null, prompt: string) => {
        try {
          const result = (threadId ? await client.request('agent.send', { projectId, threadId, prompt }) : await client.request('agent.create', { projectId, prompt })) as { runId?: string; threadId?: string }
          if (!result?.runId || !result.threadId) return null
          const echo: ChatMessage = {
            id: `local-${createUuid()}`,
            runId: result.runId,
            role: 'user',
            content: prompt,
            reasoning: null,
            tool: null,
            createdAt: Date.now(),
          }
          mergeMessages(set, get, result.threadId, [echo])
          set((state) => ({
            runThread: { ...state.runThread, [result.runId as string]: result.threadId as string },
            activeRunByThread: { ...state.activeRunByThread, [result.threadId as string]: result.runId as string },
          }))
          return result.threadId
        } catch (error) {
          set({ notice: error instanceof RemoteCallError ? error.message : 'send_failed' })
          return null
        }
      },

      steer: async (projectId: string, runId: string, prompt: string) => {
        try {
          const result = (await client.request('agent.steer', { projectId, runId, prompt })) as { ok: boolean }
          return result.ok
        } catch {
          return false
        }
      },

      cancelRun: async (projectId: string, runId: string) => {
        try {
          await client.request('agent.cancel', { projectId, runId })
          return true
        } catch {
          return false
        }
      },

      respondApproval: async (id, approved, remember, answers, supplement) => {
        try {
          await client.request('approval.respond', { approvalId: id, approved, remember, answers, supplement })
          set((state) => ({
            approvals: state.approvals.filter((item) => item.id !== id),
            resolvedApprovals: [{ id, approved, at: Date.now() }, ...state.resolvedApprovals].slice(0, 50),
          }))
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError ? error.message : 'approval_failed' })
          return false
        }
      },

      acknowledgePairing: () => set({ pairing: null }),
      clearNotice: () => set({ notice: '' }),

      clearThreadCache: async (projectId, threadId) => {
        if (!store) return
        await store.clearThread(projectId, threadId)
        set((state) => {
          const threads = state.threads.filter((thread) => !(thread.projectId === projectId && thread.id === threadId))
          const messagesByThread = { ...state.messagesByThread }
          delete messagesByThread[threadId]
          return { threads, messagesByThread, stats: state.stats }
        })
        set({ stats: await store.stats() })
      },

      clearAllCache: async () => {
        if (!store) return
        await store.clearAll()
        set({ messagesByThread: {}, threads: [], deltas: {}, stats: await store.stats() })
        set({ stats: await store.stats() })
      },

      refreshStats: async () => {
        if (!store) return
        set({ stats: await store.stats() })
      },

      compactCache: async () => {
        if (!store) return
        set({ cacheBusy: true })
        try {
          await store.compact()
          set({ stats: await store.stats() })
        } finally {
          set({ cacheBusy: false })
        }
      },
    },
  }
})

type MessageWire = {
  id: string
  role: string
  content?: string
  reasoning?: string
  tool?: { name: string; status: string; summary?: string; target?: string; detail?: string; durationMs?: number; errorCode?: string }
  at?: number
}

function toChatMessage(message: MessageWire, runId: string): ChatMessage {
  return {
    id: message.id,
    runId,
    role: message.role,
    content: message.content ?? '',
    reasoning: message.reasoning ?? null,
    tool: message.tool
      ? {
          name: message.tool.name,
          status: message.tool.status,
          summary: message.tool.summary,
          target: message.tool.target,
          detail: message.tool.detail,
          durationMs: message.tool.durationMs,
          errorCode: message.tool.errorCode,
        }
      : null,
    createdAt: message.at ?? Date.now(),
  }
}

function toCachedMessage(message: ChatMessage, projectId: string, threadId: string): CachedMessage {
  return {
    id: message.id,
    runId: message.runId,
    threadId,
    projectId,
    role: message.role,
    content: message.content,
    reasoning: message.reasoning,
    toolJson: message.tool ? JSON.stringify(message.tool) : null,
    createdAt: message.createdAt,
    updatedAt: Date.now(),
  }
}

function findThreadIdForRun(runId: string): string | null {
  return useAppStore.getState().runThread[runId] ?? null
}

function mergeMessages(set: (partial: Partial<AppState>) => void, get: () => AppState, threadId: string, incoming: ChatMessage[]): void {
  const existing = get().messagesByThread[threadId] ?? []
  const byId = new Map(existing.map((message) => [message.id, message]))
  for (const message of incoming) {
    const resolvedThreadId = threadId || findThreadIdForRun(message.runId) || ''
    byId.set(message.id, { ...message })
    if (resolvedThreadId) {
      setThreadMapping(message.runId, resolvedThreadId)
    }
  }
  const merged = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt)
  set({ messagesByThread: { ...get().messagesByThread, [threadId]: merged } })
}

function setThreadMapping(runId: string, threadId: string): void {
  const state = useAppStore.getState()
  if (state.runThread[runId] === threadId) return
  useAppStore.setState({ runThread: { ...state.runThread, [runId]: threadId } })
}

function cachedThreadToRemote(thread: CachedThread): RemoteThread {
  return {
    id: thread.threadId,
    projectId: thread.projectId,
    title: thread.title,
    status: thread.status,
    updatedAt: thread.updatedAt,
    archivedAt: thread.archivedAt,
  }
}

function remoteThreadToCached(thread: RemoteThread): CachedThread {
  return {
    projectId: thread.projectId,
    threadId: thread.id,
    title: thread.title,
    status: thread.status,
    archivedAt: thread.archivedAt ?? null,
    updatedAt: thread.updatedAt,
  }
}

function sortThreads(threads: RemoteThread[]): RemoteThread[] {
  return [...threads].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
}

function sortApprovals(approvals: ApprovalView[]): ApprovalView[] {
  return [...approvals].sort((a, b) => b.createdAt - a.createdAt)
}

async function replayIfNeeded(set: (partial: Partial<AppState>) => void, get: () => AppState): Promise<void> {
  const cursor = get().lastSeq
  if (cursor <= 0) return
  try {
    const result = await client.replayAfter(cursor)
    if (result.missed) {
      set({ notice: 'EVENT_BUFFER_MISSED' })
      await get().actions.refreshAll()
      return
    }
    for (const event of result.events) applyRemoteEvent(event, set, get)
  } catch {
    // 重放失败时下一次快照会补齐；不打断连接。
  }
}

function applyRemoteEvent(event: RemoteEvent, set: (partial: Partial<AppState>) => void, get: () => AppState): void {
  const state = get()
  if (event.seq > state.lastSeq) set({ lastSeq: event.seq })
  const data = (event.data ?? {}) as Record<string, unknown>

  switch (event.event) {
    case 'connection.ready': {
      const serverTime = Number(data.serverTime ?? 0)
      const deviceId = typeof data.deviceId === 'string' ? data.deviceId : undefined
      set({ status: { ...state.status, status: 'ready', latencyMs: client.latencyMs } })
      void serverTime
      void deviceId
      return
    }
    case 'pairing.pending':
      set({
        pairing: {
          requestId: String(data.requestId ?? ''),
          code: String(data.verificationCode ?? ''),
          deviceName: String(data.deviceName ?? ''),
          expiresAt: Number(data.expiresAt ?? 0),
        },
      })
      return
    case 'pairing.approved':
      set({ pairing: null, scopes: Array.isArray(data.scopes) ? (data.scopes as string[]) : state.scopes })
      return
    case 'pairing.rejected':
      set({ pairing: null, status: { status: 'error', errorCode: 'AUTH_FAILED', message: 'Pairing was rejected on the desktop.' } })
      client.disconnect()
      return
    case 'agent.status': {
      const projectId = String(data.projectId ?? '')
      const runId = String(data.runId ?? '')
      const threadId = typeof data.threadId === 'string' ? data.threadId : state.runThread[runId]
      if (!threadId) return
      const status = String(data.status ?? '')
      setThreadMapping(runId, threadId)
      set({
        threads: updateThread(state.threads, projectId, threadId, (thread) => ({
          ...thread,
          status,
          updatedAt: Date.now(),
          lastRunId: runId,
        })),
        activeRunByThread: isActiveStatus(status) ? { ...state.activeRunByThread, [threadId]: runId } : omitKey(state.activeRunByThread, threadId),
      })
      return
    }
    case 'agent.message': {
      const runId = String(data.runId ?? '')
      const threadId = state.runThread[runId] ?? findThreadByRun(state.threads, runId)
      if (!threadId) return
      const wire = data.message as MessageWire | undefined
      if (!wire) return
      const message = toChatMessage(wire, runId)
      if (message.role === 'user') {
        const existing = get().messagesByThread[threadId] ?? []
        const withoutEcho = existing.filter((item) => !(item.id.startsWith('local-') && item.runId === runId && item.content.trim() === message.content.trim()))
        if (withoutEcho.length !== existing.length) {
          set({ messagesByThread: { ...get().messagesByThread, [threadId]: withoutEcho } })
        }
      }
      mergeMessages(set, get, threadId, [message])
      const deltas = { ...get().deltas }
      delete deltas[message.id]
      set({ deltas })
      if (store) {
        const projectId = String(data.projectId ?? '')
        void store.upsertMessages([toCachedMessage(message, projectId, threadId)])
      }
      return
    }
    case 'agent.message-delta': {
      const messageId = String(data.messageId ?? '')
      if (!messageId) return
      set({
        deltas: {
          ...state.deltas,
          [messageId]: {
            content: String(data.content ?? ''),
            reasoning: typeof data.reasoning === 'string' ? data.reasoning : undefined,
          },
        },
      })
      return
    }
    case 'agent.thread-renamed': {
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      const title = String(data.title ?? '')
      set({ threads: updateThread(state.threads, projectId, threadId, (thread) => ({ ...thread, title })) })
      return
    }
    case 'agent.approval-resolved': {
      const approvalId = String(data.approvalId ?? '')
      if (!approvalId) return
      set({ approvals: state.approvals.filter((item) => item.id !== approvalId) })
      return
    }
    case 'approval.requested': {
      const request = data.request as ApprovalView | undefined
      if (!request?.id) return
      set({ approvals: sortApprovals([request, ...state.approvals.filter((item) => item.id !== request.id)]) })
      return
    }
    case 'approval.resolved': {
      const id = String(data.id ?? '')
      if (!id) return
      const approved = data.approved === true
      set({
        approvals: state.approvals.filter((item) => item.id !== id),
        resolvedApprovals: [{ id, approved, at: Date.now() }, ...state.resolvedApprovals].slice(0, 50),
      })
      return
    }
    case 'thread.deleted': {
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      set({
        threads: state.threads.filter((thread) => !(thread.projectId === projectId && thread.id === threadId)),
      })
      if (store) void store.clearThread(projectId, threadId)
      return
    }
    case 'run.deleted': {
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      const runId = String(data.runId ?? '')
      if (store) void store.clearRun(projectId, threadId, runId)
      return
    }
    case 'hostKey.announced':
      set({ notice: 'HOST_KEY_ROTATION_ANNOUNCED' })
      return
    default:
      return
  }
}

function isActiveStatus(status: string): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying' || status === 'queued'
}

function updateThread(threads: RemoteThread[], projectId: string, threadId: string, update: (thread: RemoteThread) => RemoteThread): RemoteThread[] {
  let found = false
  const next = threads.map((thread) => {
    if (thread.projectId !== projectId || thread.id !== threadId) return thread
    found = true
    return update(thread)
  })
  if (!found) {
    next.unshift(
      update({
        id: threadId,
        projectId,
        title: '',
        status: 'running',
        updatedAt: Date.now(),
      }),
    )
  }
  return sortThreads(next)
}

function findThreadByRun(threads: RemoteThread[], runId: string): string | null {
  return threads.find((thread) => thread.lastRunId === runId)?.id ?? null
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}
