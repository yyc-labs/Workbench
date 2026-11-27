import type { StateCreator } from 'zustand'
import type { CaptureCodeSnapshotRequest, CaptureCodeSnapshotResult, CodeSnapshotCompareResult, CodeSnapshotContentResult } from '../../shared/codeSnapshot/types'
import type { AppState } from './appStore.types'

export type CodeSnapshotActionsSlice = Pick<AppState, 'snapshotContentByKey' | 'snapshotStatusByKey' | 'snapshotCompareByKey' | 'loadSnapshotContent' | 'refreshSnapshotContent' | 'compareSnapshotWithLive' | 'closeSnapshotCompare' | 'backfillSnapshot'>

/** 与转录会话同档：只缓存最近打开的若干份快照正文。 */
const MAX_CACHED_SNAPSHOT_CONTENTS = 12

const pendingSnapshotLoads = new Map<string, Promise<CodeSnapshotContentResult | null>>()

function pruneSnapshotCache(next: Record<string, CodeSnapshotContentResult>, keepKey: string): Record<string, CodeSnapshotContentResult> {
  const keys = Object.keys(next)
  if (keys.length <= MAX_CACHED_SNAPSHOT_CONTENTS) return next
  for (const key of keys) {
    if (Object.keys(next).length <= MAX_CACHED_SNAPSHOT_CONTENTS) break
    if (key === keepKey) continue
    delete next[key]
  }
  return next
}

export const createCodeSnapshotActionsSlice: StateCreator<AppState, [], [], CodeSnapshotActionsSlice> = (set, get) => ({
  snapshotContentByKey: {},
  snapshotStatusByKey: {},
  snapshotCompareByKey: {},

  loadSnapshotContent: (refKey, fallback) => {
    const cached = get().snapshotContentByKey[refKey]
    if (cached) return Promise.resolve(cached)
    const pending = pendingSnapshotLoads.get(refKey)
    if (pending) return pending

    set((state) => ({ snapshotStatusByKey: { ...state.snapshotStatusByKey, [refKey]: 'loading' } }))
    const task = window.electronAPI
      .getCodeSnapshot(refKey, fallback)
      .then((result) => {
        set((state) => ({
          snapshotContentByKey: pruneSnapshotCache({ ...state.snapshotContentByKey, [refKey]: result }, refKey),
          snapshotStatusByKey: { ...state.snapshotStatusByKey, [refKey]: 'ready' },
        }))
        return result
      })
      .catch(() => {
        set((state) => ({ snapshotStatusByKey: { ...state.snapshotStatusByKey, [refKey]: 'error' } }))
        return null
      })
      .finally(() => {
        pendingSnapshotLoads.delete(refKey)
      })
    pendingSnapshotLoads.set(refKey, task)
    return task
  },

  refreshSnapshotContent: (refKey, fallback) => {
    pendingSnapshotLoads.delete(refKey)
    set((state) => {
      const next = { ...state.snapshotContentByKey }
      delete next[refKey]
      return { snapshotContentByKey: next }
    })
    return get().loadSnapshotContent(refKey, fallback)
  },

  compareSnapshotWithLive: (refKey, fallback) => {
    const task = window.electronAPI
      .compareCodeSnapshot(refKey, fallback)
      .then((result) => {
        set((state) => ({ snapshotCompareByKey: { ...state.snapshotCompareByKey, [refKey]: result } }))
        return result
      })
      .catch(() => null)
    return task
  },

  closeSnapshotCompare: (refKey) => {
    set((state) => ({ snapshotCompareByKey: { ...state.snapshotCompareByKey, [refKey]: undefined } }))
  },

  backfillSnapshot: (request: CaptureCodeSnapshotRequest): Promise<CaptureCodeSnapshotResult | null> => {
    return window.electronAPI
      .captureCodeSnapshot({ ...request, trigger: 'editor' })
      .then((result) => {
        // 补抓完成后让缓存失效，按新记录再读一次。
        void get().refreshSnapshotContent(result.refKey || request.refKey || '', { projectId: request.projectId, relativePath: request.relativePath })
        return result
      })
      .catch(() => null)
  },
})
