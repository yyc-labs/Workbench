import { sessionRefKey } from '../../../shared/agentRuntime/sessionKeys'
import type { AgentNativeQueueItem } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentQueuedTurn, AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../../shared/agentRuntime/types'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentImageAttachment } from '../../../shared/localAgent/types'
import { agentThreadKey } from '../../lib/agentThreadKeys'
import type { AgentQueuePreview } from '../../stores/appStore.types'

/**
 * 输入框上方唯一队列卡的行模型。
 *
 * 排队真相有两处、语义不同，但都收敛成同一行：
 * - `turn`：统一调度器里还没派发的排队轮次（queue.json，本会话之后还要发的消息）；
 * - `run`：native 已建 run、正在等项目并发槽位（queued 快照，可能属于别的会话）；
 * - `demo`：演示会话的排演条目，不会启动真实 run。
 */
export interface AgentQueueRow {
  /** operationId（turn）/ runId（run）/ 本地 id（demo）。 */
  id: string
  source: 'turn' | 'run' | 'demo'
  threadId: string
  /** 撤回/排序/插话用的会话引用；demo 没有。 */
  ref: AgentSessionRef | null
  text: string
  /** 图片本体：本窗口提交过的带 dataUrl，native 排队 run 带落盘路径；都没有时只剩计数徽标。 */
  images: LocalAgentImageAttachment[]
  files: LocalAgentFileAttachment[]
  notes: LocalAgentContextNote[]
  imageCount: number
  fileCount: number
  noteCount: number
  state: 'queued' | 'sending' | 'delivery-unknown'
  /** 派发失败原因：非空时不再自动重试，行内给「重试 / 撤回」。 */
  error?: string
  /** 可以插话进当前轮：仅未派发且本会话确实有 running run。 */
  canInterject: boolean
  /** 插话不可用时的原因，供 Tooltip 说明而不是静默置灰。 */
  interjectBlockedReason?: AgentQueueInterjectBlock
  /** 属于别的会话：卡片收进折叠行，不占当前对话的注意力。 */
  otherThread: boolean
}

export type AgentQueueInterjectBlock = 'no-running-turn' | 'already-dispatched' | 'dispatch-failed' | 'demo'

/** 演示条目不需要主进程语义，只要正文与附件就能演出来。 */
export type AgentQueueDemoItem = {
  id: string
  threadId: string
  text: string
  images?: LocalAgentImageAttachment[]
  files?: LocalAgentFileAttachment[]
}

type MergeInput = {
  /** 当前会话统一快照里的排队轮次（sending 由本函数剔除）。 */
  turns: readonly AgentQueuedTurn[]
  /** turns 所属会话引用：撤回/排序/插话都要用它。 */
  turnRef: AgentSessionRef | null
  /** 项目级 native 排队 run（含其它会话的）。 */
  runs: readonly AgentNativeQueueItem[]
  threadId: string | null
  /** 本会话是否真有 running run：决定排队项能不能当场插话。 */
  runningTurn: boolean
  previews?: Record<string, AgentQueuePreview>
  demoItems?: readonly AgentQueueDemoItem[]
}

/**
 * 合并成一条按「入队时间」排序的队列：两类条目在主进程各自 FIFO，但用户看到的是同一段时间线——
 * 谁先写的就排在前面，不需要理解两种排队机制的区别。
 *
 * 拖拽只在同类条目之间有意义（turn 排 turn、run 排 run）：已派发的 run 与还没派发的 turn
 * 的先后由主进程决定，跨类拖动会被卡片拒绝。
 */
export function mergeAgentQueueRows({ turns, turnRef, runs, threadId, runningTurn, previews = {}, demoItems = [] }: MergeInput): AgentQueueRow[] {
  const rows: Array<AgentQueueRow & { order: number }> = []
  for (const turn of turns) {
    // sending 是正在跑的这一轮，不算排队；否则每次发送都会先挂一枚「排队」行。
    if (turn.state === 'sending') continue
    rows.push({ ...turnQueueRow(turn, turnRef, threadId, runningTurn, previews[turn.operationId]), order: turn.enqueuedAt })
  }
  for (const item of runs) {
    rows.push({ ...nativeQueueRow(item, threadId, runningTurn), order: item.startedAt })
  }
  for (const item of demoItems) {
    const images = item.images ?? []
    const files = item.files ?? []
    rows.push({
      id: item.id,
      source: 'demo',
      threadId: item.threadId || (threadId ?? ''),
      ref: null,
      text: item.text,
      images,
      files,
      notes: [],
      imageCount: images.length,
      fileCount: files.length,
      noteCount: 0,
      state: 'queued',
      otherThread: false,
      canInterject: false,
      interjectBlockedReason: 'demo',
      // 演示条目只是排演，不参与真实队列的先后。
      order: Number.MAX_SAFE_INTEGER,
    })
  }
  rows.sort((a, b) => a.order - b.order)
  return rows.map(({ order: _order, ...row }) => row)
}

function turnQueueRow(turn: AgentQueuedTurn, ref: AgentSessionRef | null, threadId: string | null, runningTurn: boolean, preview?: AgentQueuePreview): AgentQueueRow {
  const images = preview?.attachments ?? []
  const files = preview?.files ?? []
  const notes = preview?.contextNotes ?? []
  const canInterject = runningTurn && turn.state === 'queued' && !turn.error
  return {
    id: turn.operationId,
    source: 'turn',
    // 统一快照按会话下发，排队轮次天然属于这个会话。
    threadId: ref?.sessionId ?? threadId ?? '',
    ref,
    text: turn.text?.trim() || turn.messageRef,
    images,
    files,
    notes,
    imageCount: turn.imageCount ?? images.length,
    fileCount: turn.fileCount ?? files.length,
    noteCount: turn.noteCount ?? notes.length,
    state: turn.state,
    ...(turn.error ? { error: turn.error } : {}),
    canInterject,
    ...(canInterject ? {} : { interjectBlockedReason: turn.error ? ('dispatch-failed' as const) : ('no-running-turn' as const) }),
    otherThread: false,
  }
}

function nativeQueueRow(item: AgentNativeQueueItem, threadId: string | null, runningTurn: boolean): AgentQueueRow {
  return {
    id: item.runId,
    source: 'run',
    threadId: item.threadId,
    ref: item.ref,
    text: item.prompt.trim() || item.title,
    images: item.attachments,
    files: item.files,
    notes: item.contextNotes,
    imageCount: item.attachments.length,
    fileCount: item.files.length,
    noteCount: item.contextNotes.length,
    state: 'queued',
    ...(item.error ? { error: item.error } : {}),
    // 已经派发成独立 run：再插话等于同一条内容送两遍，只能等它自己起跑。
    canInterject: false,
    interjectBlockedReason: item.error ? 'dispatch-failed' : runningTurn ? ('already-dispatched' as const) : ('no-running-turn' as const),
    otherThread: Boolean(threadId && item.threadId !== threadId),
  }
}

/**
 * 排队变化的失效信号：会话元信息里 queued 轮次的 (会话, run, 位置) 摘要。
 * 项目级队列以主进程为准（同一会话可能排多条），这里只在信号变化时重拉，避免每次广播都读盘。
 */
export function queuedSessionSignature(sessions: readonly AgentSessionMeta[], projectId: string): string {
  return sessions
    .filter((meta) => meta.capabilities.protocol === 'native' && meta.ref.projectId === projectId && meta.turn.status === 'queued')
    .map((meta) => (meta.turn.status === 'queued' ? `${meta.ref.sessionId}:${meta.turn.operationId}:${meta.turn.queuePosition}` : ''))
    .sort()
    .join('|')
}

/** 每个会话排了几条（会话元信息粒度）：项目级队列未加载时的兜底徽标计数。 */
export function countQueuedSessionsByThread(sessions: readonly AgentSessionMeta[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const meta of sessions) {
    if (meta.capabilities.protocol !== 'native' || meta.turn.status !== 'queued' || !meta.ref.projectId) continue
    const key = agentThreadKey(meta.ref.projectId, meta.ref.sessionId)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/**
 * 每个会话在统一调度器 queue.json 里排了几条（本窗口/其它窗口运行中再发、还没派发的轮次）。
 * 数据来自已加载的会话快照；`sending` 是当前正在跑的那轮、不算排队，与项目级 native run 队列也不重叠。
 * 侧栏徽标用它替代废弃的 localStorage 待发送队列，保证「排了就能看到图标」。
 */
export function countQueuedTurnsByThread(snapshots: Readonly<Record<string, AgentThreadSnapshot>>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const snapshot of Object.values(snapshots)) {
    const { ref } = snapshot.session
    if (!ref.projectId) continue
    const queued = snapshot.queue.reduce((total, turn) => total + (turn.state === 'sending' ? 0 : 1), 0)
    if (queued === 0) continue
    const key = agentThreadKey(ref.projectId, ref.sessionId)
    counts.set(key, (counts.get(key) ?? 0) + queued)
  }
  return counts
}
