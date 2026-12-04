import { basename } from 'path'
import { AGENT_HOOK_NOTIFY_EVENTS, type AgentHookEnvelope, type AgentHookFeishuNotifyEvent, type AgentHookGatewayConfig, type AppLocale } from '../../../shared/types'
import { type MainLocale, resolveMainLocale, translateMain } from '../mainI18n'

export type DesktopNotifyTarget = {
  projectId?: string
  threadId?: string
}

export type DesktopNotifyPayload = {
  title: string
  body: string
  target?: DesktopNotifyTarget
}

type DesktopNotifierOptions = {
  getConfig: () => AgentHookGatewayConfig | undefined
  getLocale: () => AppLocale | undefined
  /** 投递回调：窗口聚焦判断、系统通知能力检测与点击路由都由装配层实现，本类只做过滤与文案组装。 */
  showNotification: (payload: DesktopNotifyPayload) => void
}

// 桌面渠道默认只保留「提问/审批」两类，与既有审批 toast 行为对齐；完成/失败按需勾选。
const DEFAULT_DESKTOP_NOTIFY_ON: AgentHookFeishuNotifyEvent[] = ['question', 'permission-request']

function normalizeDesktopNotifyOn(notifyOn: AgentHookFeishuNotifyEvent[] | undefined): AgentHookFeishuNotifyEvent[] {
  const normalized = new Set<AgentHookFeishuNotifyEvent>()
  for (const eventName of notifyOn || []) {
    if ((AGENT_HOOK_NOTIFY_EVENTS as readonly string[]).includes(eventName)) {
      normalized.add(eventName)
    }
  }
  if (normalized.size <= 0) {
    DEFAULT_DESKTOP_NOTIFY_ON.forEach((eventName) => normalized.add(eventName))
  }
  return Array.from(normalized)
}

function rawObject(event: AgentHookEnvelope): Record<string, unknown> {
  return event.raw && typeof event.raw === 'object' && !Array.isArray(event.raw) ? (event.raw as Record<string, unknown>) : {}
}

function getProjectName(cwd: string | undefined, locale: MainLocale): string {
  if (!cwd) return translateMain(locale, 'feishu.unknownProject')
  const trimmed = cwd.replace(/[\\/]+$/, '')
  return basename(trimmed) || trimmed
}

function firstQuestionText(raw: Record<string, unknown>): string {
  const questions = Array.isArray(raw.questions) ? raw.questions : []
  const texts = questions.map((item) => (item && typeof item === 'object' && typeof (item as { question?: unknown }).question === 'string' ? (item as { question: string }).question : '')).filter(Boolean)
  return texts.join(' / ')
}

/** 钩子事件 → 桌面通知文案；不支持的规范事件返回 null。 */
function buildToast(event: AgentHookEnvelope, locale: MainLocale): { title: string; body: string } | null {
  const raw = rawObject(event)
  const project = getProjectName(event.cwd, locale)
  switch (event.canonicalEvent) {
    case 'question': {
      const command = firstQuestionText(raw) || String(raw.command || '')
      return { title: translateMain(locale, 'approval.notification.questionTitle'), body: translateMain(locale, 'approval.notification.questionBody', { command }) }
    }
    case 'permission-request': {
      const command = String(raw.command || '')
      if (raw.kind === 'file-write') {
        return { title: translateMain(locale, 'approval.notification.fileWriteTitle'), body: translateMain(locale, 'approval.notification.fileWriteBody', { command }) }
      }
      return { title: translateMain(locale, 'approval.notification.title'), body: translateMain(locale, 'approval.notification.body', { command }) }
    }
    case 'stop':
      return { title: translateMain(locale, 'hooks.desktop.completedTitle'), body: translateMain(locale, 'hooks.desktop.completedBody', { project }) }
    case 'stop-failure':
      return { title: translateMain(locale, 'hooks.desktop.failedTitle'), body: translateMain(locale, 'hooks.desktop.failedBody', { project, error: String(raw.error || '') }) }
    case 'session-end':
      return { title: translateMain(locale, 'hooks.desktop.cancelledTitle'), body: translateMain(locale, 'hooks.desktop.cancelledBody', { project }) }
    default:
      return null
  }
}

export class DesktopNotifier {
  private readonly getConfig: DesktopNotifierOptions['getConfig']
  private readonly getLocale: DesktopNotifierOptions['getLocale']
  private readonly showNotification: DesktopNotifierOptions['showNotification']
  private readonly sentEventIds = new Set<string>()

  constructor(options: DesktopNotifierOptions) {
    this.getConfig = options.getConfig
    this.getLocale = options.getLocale
    this.showNotification = options.showNotification
  }

  notifyIfNeeded(event: AgentHookEnvelope): void {
    const desktop = this.getConfig()?.desktop
    if (!desktop?.enabled) return
    const notifyOn = normalizeDesktopNotifyOn(desktop.notifyOn)
    if (!notifyOn.includes(event.canonicalEvent as AgentHookFeishuNotifyEvent)) return
    if (this.sentEventIds.has(event.eventId)) return

    const locale = resolveMainLocale(this.getLocale(), Intl.DateTimeFormat().resolvedOptions().locale)
    const toast = buildToast(event, locale)
    if (!toast) return

    this.sentEventIds.add(event.eventId)
    if (this.sentEventIds.size > 500) {
      const first = this.sentEventIds.values().next().value
      if (typeof first === 'string') this.sentEventIds.delete(first)
    }

    const raw = rawObject(event)
    const projectId = typeof raw.projectId === 'string' ? raw.projectId : undefined
    this.showNotification({
      title: toast.title,
      body: toast.body,
      target: { projectId, ...(event.sessionId ? { threadId: event.sessionId } : {}) },
    })
  }
}
