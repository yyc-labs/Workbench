import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright-core'
import { fingerprintText, targetSignature } from './wait/conditions'
import { ACTION_MARKER_MAX_PER_TAB, ACTION_MARKER_TTL_MS } from './wait/constants'
import type { PageActivityTracker } from './wait/page-activity'
import type { BrowserActionMarker, WaitTarget } from './wait/types'

/**
 * 操作前时序锚点：点击/提交/按键/步骤执行前记录 URL、文本基线、事件序列号。
 * 等待据此对齐“操作前”语义，解决点击后才等待的竞态；它只是时序锚点，不是安全边界。
 */
export interface ActionMarkerStore {
  save(marker: BrowserActionMarker): void
  latest(tabId: string): BrowserActionMarker | null
  get(tabId: string, actionId: string): BrowserActionMarker | null
  resolve(tabId: string, actionId?: string): BrowserActionMarker | null
  dropTab(tabId: string): void
  clear(): void
}

export function createActionMarkerStore(options: { now?: () => number; ttlMs?: number; maxPerTab?: number } = {}): ActionMarkerStore {
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.ttlMs ?? ACTION_MARKER_TTL_MS
  const maxPerTab = options.maxPerTab ?? ACTION_MARKER_MAX_PER_TAB
  const byTab = new Map<string, BrowserActionMarker[]>()

  function prune(tabId: string): BrowserActionMarker[] {
    const current = now()
    const list = (byTab.get(tabId) ?? []).filter((marker) => current - marker.createdAt <= ttlMs)
    if (list.length > maxPerTab) list.splice(0, list.length - maxPerTab)
    if (list.length > 0) byTab.set(tabId, list)
    else byTab.delete(tabId)
    return list
  }

  return {
    save(marker) {
      const list = prune(marker.tabId)
      list.push(marker)
      if (list.length > maxPerTab) list.splice(0, list.length - maxPerTab)
      byTab.set(marker.tabId, list)
    },
    latest(tabId) {
      const list = prune(tabId)
      return list[list.length - 1] ?? null
    },
    get(tabId, actionId) {
      return prune(tabId).find((marker) => marker.actionId === actionId) ?? null
    },
    resolve(tabId, actionId) {
      if (actionId) return prune(tabId).find((marker) => marker.actionId === actionId) ?? null
      const list = prune(tabId)
      return list[list.length - 1] ?? null
    },
    dropTab(tabId) {
      byTab.delete(tabId)
    },
    clear() {
      byTab.clear()
    },
  }
}

export interface ActionMarkerInput {
  tabId: string
  page: Page
  tracker: PageActivityTracker
  /** 本次操作的目标：记录该目标的文本基线，供随后 textStable 使用。 */
  target?: WaitTarget
  targetLocatorText?: () => Promise<string>
}

export async function buildActionMarker(input: ActionMarkerInput): Promise<BrowserActionMarker> {
  const snapshot = input.tracker.state
  const bodyText = await input.page.evaluate(() => document.body?.innerText ?? '').catch(() => '')
  const bodyFingerprint = fingerprintText(bodyText)
  const textBaselines: Record<string, string> = { [targetSignature(undefined)]: bodyFingerprint }
  if (input.target) {
    let targetText = ''
    try {
      targetText = input.targetLocatorText ? await input.targetLocatorText() : ''
    } catch {
      targetText = ''
    }
    textBaselines[targetSignature(input.target)] = fingerprintText(targetText)
  }
  return {
    actionId: randomUUID(),
    tabId: input.tabId,
    createdAt: Date.now(),
    urlBefore: input.page.url(),
    bodyTextBaseline: bodyFingerprint,
    textBaselines,
    responseSeq: snapshot.latestResponseSeq(),
    popupAttemptSeq: snapshot.latestPopupSeq(),
    downloadSeq: snapshot.latestDownloadSeq(),
  }
}

/** 步骤内联等待用的操作前基线（无 actionId 时回退到最近 marker）。 */
export function markerBaselines(marker: BrowserActionMarker | null): Pick<BrowserActionMarker, 'urlBefore' | 'bodyTextBaseline' | 'textBaselines' | 'responseSeq' | 'popupAttemptSeq' | 'downloadSeq'> | undefined {
  if (!marker) return undefined
  return {
    urlBefore: marker.urlBefore,
    bodyTextBaseline: marker.bodyTextBaseline,
    textBaselines: marker.textBaselines,
    responseSeq: marker.responseSeq,
    popupAttemptSeq: marker.popupAttemptSeq,
    downloadSeq: marker.downloadSeq,
  }
}
