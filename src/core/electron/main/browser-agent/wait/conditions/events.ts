import { compileGlob } from '../glob'
import type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'

export class ResponseCondition implements WaitConditionInstance {
  readonly type = 'response'
  private readonly urlGlob: RegExp | null

  constructor(
    private readonly url: string | undefined,
    private readonly method: string | undefined,
    private readonly status: { min?: number; max?: number } | undefined,
    private readonly lookbackMs: number,
  ) {
    this.urlGlob = url ? compileGlob(url) : null
  }

  label(): string {
    return 'response'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const activity = ctx.activity.snapshot()
    const markerSeq = ctx.marker?.responseSeq
    const earliest = ctx.waitStartedAt - this.lookbackMs
    const candidates = activity.responses.filter((response) => (markerSeq !== undefined ? response.seq > markerSeq : response.responseReceivedAt >= earliest))
    for (const response of candidates) {
      if (this.urlGlob && !this.urlGlob.test(response.url)) continue
      if (this.method && this.method.toUpperCase() !== response.method.toUpperCase()) continue
      if (this.status?.min !== undefined && response.status < this.status.min) continue
      if (this.status?.max !== undefined && response.status > this.status.max) continue
      return {
        matched: true,
        satisfiable: true,
        observed: { response: { url: response.url, method: response.method, status: response.status, matchedBeforeWait: response.responseReceivedAt < ctx.waitStartedAt } },
      }
    }
    return { matched: false, satisfiable: true, reason: 'no_response' }
  }
}

export class DownloadCondition implements WaitConditionInstance {
  readonly type = 'download'
  private readonly filenameGlob: RegExp | null
  private baselineSeq: number | null = null

  constructor(filenamePattern: string | undefined) {
    this.filenameGlob = filenamePattern ? compileGlob(filenamePattern) : null
  }

  label(): string {
    return 'download'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const activity = ctx.activity.snapshot()
    if (this.baselineSeq === null) {
      const latest = activity.downloads[activity.downloads.length - 1]?.seq ?? 0
      this.baselineSeq = ctx.marker?.downloadSeq ?? latest
    }
    const candidates = activity.downloads.filter((download) => download.seq > (this.baselineSeq ?? 0))
    for (const download of candidates) {
      if (this.filenameGlob && !this.filenameGlob.test(download.filename)) continue
      if (download.state === 'completed') {
        return { matched: true, satisfiable: true, observed: { download: { filename: download.filename, ...(download.path ? { path: download.path } : {}), state: download.state } } }
      }
      if (download.state === 'denied') {
        const reason = download.reason === 'too_large' ? 'download_too_large' : 'download_denied'
        return { matched: false, satisfiable: false, reason }
      }
      if (download.state === 'interrupted') return { matched: false, satisfiable: false, reason: 'download_failed' }
    }
    return { matched: false, satisfiable: true }
  }
}

export class PopupCondition implements WaitConditionInstance {
  readonly type = 'popup'
  private readonly urlGlob: RegExp | null
  private baselineSeq: number | null = null

  constructor(urlPattern: string | undefined) {
    this.urlGlob = urlPattern ? compileGlob(urlPattern) : null
  }

  label(): string {
    return 'popup'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const activity = ctx.activity.snapshot()
    if (this.baselineSeq === null) {
      const latest = activity.popups[activity.popups.length - 1]?.seq ?? 0
      this.baselineSeq = ctx.marker?.popupAttemptSeq ?? latest
    }
    const attempts = activity.popups.filter((attempt) => attempt.openerTabId === ctx.tabId && attempt.seq > (this.baselineSeq ?? 0))
    for (const attempt of attempts) {
      if (attempt.status === 'suppressed') {
        if (attempt.reason === 'scope_limit') return { matched: false, satisfiable: false, reason: 'popup_suppressed' }
        continue
      }
      const url = attempt.url ?? ''
      if (this.urlGlob && !this.urlGlob.test(url)) continue
      return {
        matched: true,
        satisfiable: true,
        observed: { popup: { tabId: attempt.tabId ?? '', url, title: '' } },
      }
    }
    // 已有弹窗但 URL 还没匹配：可能仍在导航，等到 deadline 再报 popup_url_mismatch。
    const created = attempts.some((attempt) => attempt.status === 'created')
    return { matched: false, satisfiable: true, ...(created && this.urlGlob ? { reason: 'popup_url_mismatch' as const } : {}) }
  }
}
