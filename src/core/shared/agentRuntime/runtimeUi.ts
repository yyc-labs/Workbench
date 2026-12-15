/**
 * 会话徽标与输入区能力分流（纯函数，docs/reference/agent-runtime-architecture.md §10 / §13.6）。
 *
 * 徽标只从四维状态派生（turn / connection / auth / state），不读任何合并状态字段；
 * 输入区按能力快照分流：只读 / 发送 / 插话 / 排队。
 */
import { canCancelTurn, canSend, canSteer } from './capabilities'
import type { AgentConfigOption, AgentSessionMeta, AgentThreadSnapshot } from './types'

export type AgentRuntimeBadgeKind = 'running' | 'queued' | 'waiting-approval' | 'failed' | 'disconnected' | 'auth-required' | 'archived' | 'readonly'

export type AgentRuntimeBadge = { kind: AgentRuntimeBadgeKind }

/** 列表/头部徽标：顺序固定，UI 直接按顺序渲染。 */
export function deriveSessionBadges(meta: AgentSessionMeta | null | undefined): AgentRuntimeBadge[] {
  if (!meta) return []
  const badges: AgentRuntimeBadge[] = []
  if (meta.state === 'archived') badges.push({ kind: 'archived' })
  if (!meta.capabilities.actions.send) badges.push({ kind: 'readonly' })
  if (meta.connection === 'disconnected' || meta.connection === 'failed') badges.push({ kind: 'disconnected' })
  if (meta.auth === 'required' || meta.auth === 'failed') badges.push({ kind: 'auth-required' })
  switch (meta.turn.status) {
    case 'running':
      badges.push({ kind: 'running' })
      break
    case 'queued':
      badges.push({ kind: 'queued' })
      break
    case 'waiting-approval':
      badges.push({ kind: 'waiting-approval' })
      break
    case 'failed':
      badges.push({ kind: 'failed' })
      break
    default:
      break
  }
  return badges
}

export type AgentRuntimeComposerMode = 'hidden' | 'readonly' | 'send' | 'steer' | 'queue'

/** 输入区形态：只读会话不给输入框；运行中按 steer 能力决定插话还是排队。 */
export function deriveComposerMode(snapshot: AgentThreadSnapshot | null | undefined): AgentRuntimeComposerMode {
  if (!snapshot) return 'hidden'
  const capabilities = snapshot.session.capabilities
  if (!canSend(capabilities)) return 'readonly'
  if (snapshot.session.turn.status === 'running') return canSteer(capabilities) ? 'steer' : 'queue'
  if (snapshot.session.turn.status === 'queued') return 'queue'
  return 'send'
}

/** 运行中且有内容时唯一主操作：空文本显示停止，有文本显示发送（插话/排队）。 */
export function derivePrimaryAction(mode: AgentRuntimeComposerMode, hasInput: boolean, turnStatus: AgentSessionMeta['turn']['status']): 'send' | 'stop' | 'none' {
  if (mode === 'hidden' || mode === 'readonly') return 'none'
  if (turnStatus === 'running' && !hasInput) return 'stop'
  return 'send'
}

/** 队列项动作：queued 可撤回；sending 只能等/取消整轮；delivery-unknown 由用户决定重发或丢弃。 */
export function deriveQueuedTurnActions(state: 'queued' | 'sending' | 'delivery-unknown'): Array<'withdraw' | 'cancel' | 'resend' | 'discard'> {
  if (state === 'queued') return ['withdraw']
  if (state === 'sending') return ['cancel']
  return ['resend', 'discard']
}

/** 有些 Agent（如 CodeBuddy）会把会话模式同时塞进 configOptions（id=mode / Permission Mode）。 */
export function isSessionModeConfig(option: Pick<AgentConfigOption, 'id' | 'name'>): boolean {
  return /^(?:agent[-_]?)?mode$/i.test(option.id) || /permission\s*mode|审批模式/i.test(option.name)
}

/** 模型配置项（id/name 命中 model）：输入框把它当模型下拉渲染，不再重复进配置列表。 */
export function isModelConfigOption(option: Pick<AgentConfigOption, 'id' | 'name'>): boolean {
  return /model|模型/i.test(`${option.id} ${option.name}`)
}

/**
 * 能单独渲染的配置项：已经有 modes 清单时，把配置里重复的「模式」项剔掉，
 * 否则输入框里会并排出现两个同值下拉（模式一个、Permission Mode 一个）。
 */
export function visibleConfigOptions(options: readonly AgentConfigOption[], hasModes: boolean): AgentConfigOption[] {
  return hasModes ? options.filter((option) => !isSessionModeConfig(option)) : [...options]
}
