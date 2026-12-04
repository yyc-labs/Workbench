import { basename } from 'path'
import { AGENT_HOOK_NOTIFY_EVENTS, type AgentHookEnvelope, type AgentHookFeishuNotifyEvent, type AgentHookGatewayConfig, type AppLocale } from '../../../shared/types'
import { type MainLocale, resolveMainLocale, toFeishuLocaleTag, translateMain } from '../mainI18n'

type FeishuNotifierOptions = {
  getConfig: () => AgentHookGatewayConfig | undefined
  getLocale: () => AppLocale | undefined
}

type CachedTenantToken = {
  accessToken: string
  expiresAt: number
}

const TOKEN_ENDPOINT = 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal'
const MESSAGE_ENDPOINT = 'https://open.feishu.cn/open-apis/im/v1/messages'
const TOKEN_REFRESH_BUFFER_MS = 60_000
const DEFAULT_NOTIFY_ON: AgentHookFeishuNotifyEvent[] = ['stop', 'stop-failure', 'permission-request', 'question']

function normalizeNotifyOn(notifyOn: AgentHookFeishuNotifyEvent[] | undefined): AgentHookFeishuNotifyEvent[] {
  const normalized = new Set<AgentHookFeishuNotifyEvent>()
  for (const eventName of notifyOn || []) {
    if ((AGENT_HOOK_NOTIFY_EVENTS as readonly string[]).includes(eventName)) {
      normalized.add(eventName)
    }
  }

  if (normalized.size <= 0) {
    DEFAULT_NOTIFY_ON.forEach((eventName) => normalized.add(eventName))
  } else {
    normalized.add('permission-request')
  }

  return Array.from(normalized)
}

function getFeishuConfig(config: AgentHookGatewayConfig | undefined) {
  const feishu = config?.feishu
  return {
    enabled: Boolean(feishu?.enabled),
    appId: feishu?.appId?.trim() || '',
    appSecret: feishu?.appSecret?.trim() || '',
    receiveId: feishu?.receiveId?.trim() || '',
    receiveIdType: feishu?.receiveIdType || 'open_id',
    notifyOn: normalizeNotifyOn(feishu?.notifyOn),
  }
}

function shouldNotifyEvent(event: AgentHookEnvelope, notifyOn: AgentHookFeishuNotifyEvent[]): boolean {
  return notifyOn.includes(event.canonicalEvent as AgentHookFeishuNotifyEvent)
}

function providerLabel(provider: AgentHookEnvelope['provider'], locale: MainLocale): string {
  if (provider === 'codex-cli') return 'Codex CLI'
  if (provider === 'claude-code') return 'Claude Code'
  if (provider === 'local-agent') return translateMain(locale, 'feishu.builtinAgent')
  return 'AI Agent'
}

function shortId(value: string | undefined): string {
  if (!value) return '-'
  return value.length > 12 ? value.slice(-12) : value
}

function escapeCardText(value: string | undefined): string {
  return (value || '-').replace(/[`<>]/g, ' ')
}

/** 本地 Agent 事件的正文摘要：审批命令 > 首个提问 > 失败原因，用于让卡片/消息能直接看懂发生了什么。 */
function localEventDetail(event: AgentHookEnvelope): string | undefined {
  if (event.provider !== 'local-agent') return undefined
  const raw = event.raw && typeof event.raw === 'object' && !Array.isArray(event.raw) ? (event.raw as Record<string, unknown>) : undefined
  if (!raw) return undefined
  if (typeof raw.command === 'string' && raw.command.trim()) return raw.command
  const questions = Array.isArray(raw.questions) ? raw.questions : []
  for (const item of questions) {
    if (item && typeof item === 'object' && typeof (item as { question?: unknown }).question === 'string') {
      return (item as { question: string }).question
    }
  }
  if (typeof raw.error === 'string' && raw.error.trim()) return raw.error
  return undefined
}

function getProjectName(cwd: string | undefined, locale: MainLocale): string {
  if (!cwd) return translateMain(locale, 'feishu.unknownProject')
  const trimmed = cwd.replace(/[\\/]+$/, '')
  return basename(trimmed) || trimmed
}

function formatEventTime(timestamp: number, locale: MainLocale): string {
  return new Date(timestamp).toLocaleString(locale, {
    hour12: false,
  })
}

function eventStatusLabel(event: AgentHookEnvelope, locale: MainLocale): string {
  if (event.canonicalEvent === 'permission-request') return translateMain(locale, 'feishu.waitingApproval')
  if (event.canonicalEvent === 'question') return translateMain(locale, 'feishu.waitingAnswer')
  if (event.canonicalEvent === 'stop-failure') return translateMain(locale, 'feishu.runFailed')
  if (event.canonicalEvent === 'session-end') return translateMain(locale, 'feishu.sessionEnded')
  return translateMain(locale, 'feishu.completed')
}

function buildInteractiveCard(event: AgentHookEnvelope, locale: MainLocale): Record<string, unknown> {
  const provider = providerLabel(event.provider, locale)
  const projectName = getProjectName(event.cwd, locale)
  const session = shortId(event.sessionId)
  const turn = shortId(event.turnId)
  const time = formatEventTime(event.receivedAt, locale)
  const status = eventStatusLabel(event, locale)
  const toolName = escapeCardText(event.toolName)
  const permissionMode = escapeCardText(event.permissionMode)
  const showPermissionDetails = event.canonicalEvent === 'permission-request' || Boolean(event.toolName || event.permissionMode)
  const template = event.canonicalEvent === 'stop-failure' ? 'red' : event.canonicalEvent === 'permission-request' || event.canonicalEvent === 'question' ? 'orange' : 'green'

  return {
    header: {
      title: {
        tag: 'plain_text',
        content: `${projectName} ${status}`,
      },
      template,
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**${translateMain(locale, 'feishu.agentLabel')}**\n${provider}`,
        },
      },
      {
        tag: 'column_set',
        flex_mode: 'stretch',
        columns: [
          {
            tag: 'column',
            width: 'weighted',
            weight: 1,
            elements: [
              {
                tag: 'markdown',
                content: `**${translateMain(locale, 'feishu.eventLabel')}**\n${escapeCardText(event.providerEvent)}`,
              },
            ],
          },
          {
            tag: 'column',
            width: 'weighted',
            weight: 1,
            elements: [
              {
                tag: 'markdown',
                content: `**${translateMain(locale, 'feishu.timeLabel')}**\n${escapeCardText(time)}`,
              },
            ],
          },
        ],
      },
      ...(showPermissionDetails
        ? [
            {
              tag: 'column_set',
              flex_mode: 'stretch',
              columns: [
                {
                  tag: 'column',
                  width: 'weighted',
                  weight: 1,
                  elements: [
                    {
                      tag: 'markdown',
                      content: `**${translateMain(locale, 'feishu.toolLabel')}**\n${toolName}`,
                    },
                  ],
                },
                {
                  tag: 'column',
                  width: 'weighted',
                  weight: 1,
                  elements: [
                    {
                      tag: 'markdown',
                      content: `**${translateMain(locale, 'feishu.permissionModeLabel')}**\n${permissionMode}`,
                    },
                  ],
                },
              ],
            },
          ]
        : []),
      ...(localEventDetail(event)
        ? [
            {
              tag: 'div',
              text: {
                tag: 'lark_md',
                content: `**${translateMain(locale, 'feishu.detailLabel')}**\n${escapeCardText(localEventDetail(event))}`,
              },
            },
          ]
        : []),
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**${translateMain(locale, 'feishu.directoryLabel')}**\n\`${escapeCardText(event.cwd)}\``,
        },
      },
      {
        tag: 'note',
        elements: [
          {
            tag: 'plain_text',
            content: `${translateMain(locale, 'feishu.sessionLabel')} ${session}  |  ${translateMain(locale, 'feishu.turnLabel')} ${turn}`,
          },
        ],
      },
    ],
  }
}

function buildPostMessage(event: AgentHookEnvelope, locale: MainLocale): Record<string, unknown> {
  const provider = providerLabel(event.provider, locale)
  const projectName = getProjectName(event.cwd, locale)
  const session = shortId(event.sessionId)
  const turn = shortId(event.turnId)
  const time = formatEventTime(event.receivedAt, locale)
  const status = eventStatusLabel(event, locale)
  const content: Array<Array<{ tag: 'text'; text: string }>> = [
    [{ tag: 'text', text: `${translateMain(locale, 'feishu.agentLabel')}: ${provider}` }],
    [{ tag: 'text', text: `${translateMain(locale, 'feishu.eventLabel')}: ${event.providerEvent}` }],
    [{ tag: 'text', text: `${translateMain(locale, 'feishu.timeLabel')}: ${time}` }],
    [{ tag: 'text', text: `${translateMain(locale, 'feishu.directoryLabel')}: ${event.cwd || '-'}` }],
  ]

  if (event.toolName) {
    content.push([{ tag: 'text', text: `${translateMain(locale, 'feishu.toolLabel')}: ${event.toolName}` }])
  }
  const detail = localEventDetail(event)
  if (detail) {
    content.push([{ tag: 'text', text: `${translateMain(locale, 'feishu.detailLabel')}: ${detail}` }])
  }
  if (event.permissionMode) {
    content.push([{ tag: 'text', text: `${translateMain(locale, 'feishu.permissionModeLabel')}: ${event.permissionMode}` }])
  }
  content.push([
    {
      tag: 'text',
      text: `${translateMain(locale, 'feishu.sessionLabel')}: ${session}   ${translateMain(locale, 'feishu.turnLabel')}: ${turn}`,
    },
  ])

  return {
    [toFeishuLocaleTag(locale)]: {
      title: `${projectName} ${status}`,
      content,
    },
  }
}

function buildPlainText(event: AgentHookEnvelope, locale: MainLocale): string {
  const provider = providerLabel(event.provider, locale)
  const projectName = getProjectName(event.cwd, locale)
  const parts = [`${projectName} ${eventStatusLabel(event, locale)}`, `${translateMain(locale, 'feishu.agentLabel')}: ${provider}`, `${translateMain(locale, 'feishu.eventLabel')}: ${event.providerEvent}`, `${translateMain(locale, 'feishu.timeLabel')}: ${formatEventTime(event.receivedAt, locale)}`]
  if (event.cwd) parts.push(`${translateMain(locale, 'feishu.directoryLabel')}: ${event.cwd}`)
  if (event.toolName) parts.push(`${translateMain(locale, 'feishu.toolLabel')}: ${event.toolName}`)
  const detail = localEventDetail(event)
  if (detail) parts.push(`${translateMain(locale, 'feishu.detailLabel')}: ${detail}`)
  if (event.permissionMode) parts.push(`${translateMain(locale, 'feishu.permissionModeLabel')}: ${event.permissionMode}`)
  if (event.sessionId) parts.push(`${translateMain(locale, 'feishu.sessionLabel')}: ${shortId(event.sessionId)}`)
  if (event.turnId) parts.push(`${translateMain(locale, 'feishu.turnLabel')}: ${shortId(event.turnId)}`)
  return parts.join('\n')
}

export class FeishuNotifier {
  private readonly getConfig: FeishuNotifierOptions['getConfig']
  private readonly getLocale: FeishuNotifierOptions['getLocale']
  private cachedTenantToken: CachedTenantToken | null = null
  private readonly sentEventIds = new Set<string>()
  private readonly pendingEventIds = new Set<string>()

  constructor(options: FeishuNotifierOptions) {
    this.getConfig = options.getConfig
    this.getLocale = options.getLocale
  }

  async notifyIfNeeded(event: AgentHookEnvelope): Promise<void> {
    const config = getFeishuConfig(this.getConfig())
    if (!config.enabled || !shouldNotifyEvent(event, config.notifyOn)) return
    if (!config.appId || !config.appSecret || !config.receiveId) return
    if (this.sentEventIds.has(event.eventId)) return
    if (this.pendingEventIds.has(event.eventId)) return

    this.pendingEventIds.add(event.eventId)
    try {
      const tenantAccessToken = await this.getTenantAccessToken(config.appId, config.appSecret)
      await this.sendCompletionMessage(tenantAccessToken, config.receiveId, config.receiveIdType, event)
      this.sentEventIds.add(event.eventId)
      if (this.sentEventIds.size > 500) {
        const first = this.sentEventIds.values().next().value
        if (typeof first === 'string') this.sentEventIds.delete(first)
      }
    } finally {
      this.pendingEventIds.delete(event.eventId)
    }
  }

  private async getTenantAccessToken(appId: string, appSecret: string): Promise<string> {
    const cached = this.cachedTenantToken
    if (cached && cached.expiresAt > Date.now() + TOKEN_REFRESH_BUFFER_MS) {
      return cached.accessToken
    }

    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        app_id: appId,
        app_secret: appSecret,
      }),
    })
    if (!response.ok) {
      throw new Error(`Feishu token request failed: HTTP ${response.status}`)
    }

    const payload = (await response.json()) as {
      code?: number
      msg?: string
      tenant_access_token?: string
      expire?: number
    }
    if (payload.code !== 0 || !payload.tenant_access_token) {
      throw new Error(`Feishu token request failed: ${payload.msg || 'unknown error'}`)
    }

    this.cachedTenantToken = {
      accessToken: payload.tenant_access_token,
      expiresAt: Date.now() + Math.max(0, Number(payload.expire || 0) * 1000),
    }
    return payload.tenant_access_token
  }

  private async sendCompletionMessage(tenantAccessToken: string, receiveId: string, receiveIdType: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id', event: AgentHookEnvelope): Promise<void> {
    const locale = resolveMainLocale(this.getLocale(), Intl.DateTimeFormat().resolvedOptions().locale)

    try {
      await this.sendMessage({
        tenantAccessToken,
        receiveId,
        receiveIdType,
        msgType: 'interactive',
        content: buildInteractiveCard(event, locale),
      })
      return
    } catch {
      // Fall through to a simpler, widely-supported message format.
    }

    try {
      await this.sendMessage({
        tenantAccessToken,
        receiveId,
        receiveIdType,
        msgType: 'post',
        content: buildPostMessage(event, locale),
      })
      return
    } catch {
      // Final fallback is plain text.
    }

    await this.sendMessage({
      tenantAccessToken,
      receiveId,
      receiveIdType,
      msgType: 'text',
      content: { text: buildPlainText(event, locale) },
    })
  }

  private async sendMessage(input: { tenantAccessToken: string; receiveId: string; receiveIdType: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id'; msgType: 'interactive' | 'post' | 'text'; content: Record<string, unknown> }): Promise<void> {
    const response = await fetch(`${MESSAGE_ENDPOINT}?receive_id_type=${encodeURIComponent(input.receiveIdType)}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.tenantAccessToken}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        receive_id: input.receiveId,
        msg_type: input.msgType,
        content: JSON.stringify(input.content),
      }),
    })
    if (!response.ok) {
      throw new Error(`Feishu message request failed: HTTP ${response.status}`)
    }

    const payload = (await response.json()) as {
      code?: number
      msg?: string
    }
    if (payload.code !== 0) {
      throw new Error(`Feishu message request failed: ${payload.msg || 'unknown error'}`)
    }
  }
}
