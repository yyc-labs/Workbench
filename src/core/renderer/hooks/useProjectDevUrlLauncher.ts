import { useCallback, useSyncExternalStore } from 'react'
import { getActiveRunTaskUrls, isPrimaryRunTaskUrlPending } from '../../shared/runTasks'
import { useAppStore } from '../stores/appStore'

const OPEN_DEV_URL_TIMEOUT_MS = 30_000

/**
 * 「启动并等链接出来再打开浏览器」的等待状态放在模块级，不放组件里：
 * 头部悬浮卡（以及项目页任何入口）随时可能卸载，卸载不能取消这次等待，
 * 否则点完一键启动切去看内置终端就永远不会打开浏览器。
 */
type DevUrlWaiter = {
  /** 旧式裸进程已经 running 过：随后 stopped/error 视为启动失败，不再干等。 */
  sawRunning: boolean
  timeoutId: ReturnType<typeof setTimeout>
}

const waiters = new Map<string, DevUrlWaiter>()
const listeners = new Set<() => void>()
let storeUnsubscribe: (() => void) | null = null

function notify(): void {
  for (const listener of listeners) listener()
}

function processStatus(projectId: string): 'running' | 'stopping' | 'stopped' | 'error' {
  return useAppStore.getState().processes[projectId]?.status ?? 'stopped'
}

function hasRampingRunTasks(projectId: string): boolean {
  const states = useAppStore.getState().runTaskStates[projectId]
  return Boolean(states && Object.values(states).some((item) => item.state === 'starting' || item.state === 'waiting'))
}

/** 首选开发链接：主链接任务未就绪时不给兜底，避免开成先起来的那个任务。 */
function resolveFirstDevUrl(projectId: string): string | null {
  const state = useAppStore.getState()
  const runTaskConfig = state.runTaskConfigs[projectId]
  const runTaskStates = state.runTaskStates[projectId]
  if (isPrimaryRunTaskUrlPending(runTaskConfig, runTaskStates)) return null
  const runTaskUrls = getActiveRunTaskUrls(runTaskConfig, runTaskStates)
  if (runTaskUrls.length > 0) return runTaskUrls[0]
  const urls = state.processUrls[projectId] ?? []
  return state.processes[projectId]?.status === 'running' && urls.length > 0 ? urls[0] : null
}

function openDevUrl(url: string): void {
  window.electronAPI.openExternal(url).catch((error) => {
    console.warn('[devUrlLauncher] openExternal failed:', url, error)
  })
}

function releaseWaiter(projectId: string): void {
  const waiter = waiters.get(projectId)
  if (!waiter) return
  clearTimeout(waiter.timeoutId)
  waiters.delete(projectId)
  if (waiters.size === 0 && storeUnsubscribe) {
    storeUnsubscribe()
    storeUnsubscribe = null
  }
  notify()
}

function evaluateWaiters(): void {
  for (const [projectId, waiter] of [...waiters]) {
    const status = processStatus(projectId)
    if (status === 'stopping') {
      releaseWaiter(projectId)
      continue
    }
    if (status === 'running') waiter.sawRunning = true
    const url = resolveFirstDevUrl(projectId)
    if (url) {
      releaseWaiter(projectId)
      openDevUrl(url)
      continue
    }
    // 进程起过又挂掉，或任务链接永远等不到（超时兜底在 setTimeout 里）。
    if (waiter.sawRunning && (status === 'stopped' || status === 'error')) releaseWaiter(projectId)
  }
}

export function isDevUrlOpenPending(projectId: string): boolean {
  return waiters.has(projectId)
}

export function subscribeDevUrlOpenPending(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 立即打开现成链接，否则启动任务并挂起等待（同一项目重复点击不会重复启动）。 */
export async function requestDevUrlOpen(projectId: string): Promise<void> {
  const readyUrl = resolveFirstDevUrl(projectId)
  if (readyUrl) {
    openDevUrl(readyUrl)
    return
  }
  if (isDevUrlOpenPending(projectId) || processStatus(projectId) === 'stopping') return

  const state = useAppStore.getState()
  const project = state.projects.find((item) => item.id === projectId)
  if (!project) return

  const status = processStatus(projectId)
  waiters.set(projectId, {
    sawRunning: status === 'running',
    timeoutId: setTimeout(() => releaseWaiter(projectId), OPEN_DEV_URL_TIMEOUT_MS),
  })
  if (!storeUnsubscribe) storeUnsubscribe = useAppStore.subscribe(evaluateWaiters)
  notify()

  // 任务已经在跑（或已在 ramping）时只等链接，不再重复下发启动。
  if (status === 'running' || hasRampingRunTasks(projectId)) return

  try {
    const result = await state.startAllRunTasks(projectId, project.path)
    if (!result.started) {
      if (result.error) console.warn('[devUrlLauncher] start all run tasks failed:', result.error)
      releaseWaiter(projectId)
    }
  } catch (error) {
    console.warn('[devUrlLauncher] start all run tasks failed:', error)
    releaseWaiter(projectId)
  }
}

interface UseProjectDevUrlLauncherOptions {
  projectId: string
}

/**
 * 一键启动入口的薄封装：链接判据与启动编排都在模块级协调器里（读 store 派生），
 * 组件只拿「是否在等待」用于转圈，卸载不再影响这次等待。
 */
export function useProjectDevUrlLauncher({ projectId }: UseProjectDevUrlLauncherOptions) {
  const pendingOpenDevUrl = useSyncExternalStore(subscribeDevUrlOpenPending, () => isDevUrlOpenPending(projectId))

  const startAndOpenDevUrl = useCallback(() => void requestDevUrlOpen(projectId), [projectId])

  return {
    pendingOpenDevUrl,
    startAndOpenDevUrl,
  }
}
