import { isActiveStatus } from './format'

/** 排序只需要这几个字段：手机端的 RemoteThread 结构直接满足。 */
type OrderableThread = {
  id: string
  status: string
  updatedAt?: number
  createdAt?: number
  /** 当前这一轮 run 在电脑上的开始时间；没有活跃 run 时为 null/undefined。 */
  activeRunStartedAt?: number | null
}

/** 时间相同时用 id 兜底，保证同一份数据每次排出来的顺序都一样。 */
function compareById(left: OrderableThread, right: OrderableThread): number {
  if (left.id === right.id) return 0
  return left.id < right.id ? -1 : 1
}

/** 运行中会话的「开跑时间」：卡片顺序和列表占位都认它。 */
function threadStartTime(thread: OrderableThread): number {
  const startedAt = thread.activeRunStartedAt ?? 0
  if (startedAt > 0) return startedAt
  return thread.createdAt ?? thread.updatedAt ?? 0
}

/**
 * 会话列表的排序基准时间。
 *
 * 运行中的会话不能跟着 updatedAt 走：手机上每收到一条状态事件都会把 updatedAt 顶到「现在」，
 * 两条并行的会话就会互相顶位，列表看着一直在切换。这里改用「这一轮开始的时间」当基准——
 * 开跑前后位置固定，其它会话也不会被它挤来挤去；等这一轮结束、状态回到终态，才重新按真实
 * updatedAt（收尾时间）落位，也就是「跑完了才按顺序排」。
 * 拿不到开跑时间（老缓存只存了状态）时退回 updatedAt，顺序同样是确定的。
 */
export function threadOrderTime(thread: OrderableThread): number {
  if (isActiveStatus(thread.status)) {
    const startedAt = thread.activeRunStartedAt ?? 0
    if (startedAt > 0) return startedAt
    return thread.updatedAt ?? thread.createdAt ?? 0
  }
  return thread.updatedAt ?? 0
}

/** 会话列表顺序：最近活跃在前，运行中的会话停在开跑那一刻的位置。 */
export function orderThreadsByRecency<T extends OrderableThread>(threads: T[]): T[] {
  return [...threads].sort((left, right) => threadOrderTime(right) - threadOrderTime(left) || compareById(left, right))
}

/** 运行中的卡片顺序：先开始的在前，运行期间不会因为状态事件重排。 */
export function orderThreadsByStart<T extends OrderableThread>(threads: T[]): T[] {
  return [...threads].sort((left, right) => threadStartTime(left) - threadStartTime(right) || compareById(left, right))
}
