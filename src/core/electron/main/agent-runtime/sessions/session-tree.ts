/**
 * 子会话关联与会话树（docs/reference/agent-runtime-architecture.md §7）。
 *
 * 关联里不存运行状态；patch 语义：字段缺省 = 不变，null = 清除，canCancel 整体替换。
 * 工作目录 cwd / additionalDirectories 分别独立继承父会话。
 * 从 UI 移除子会话只 detach，不向 Agent 发 close。
 */
import { sessionRefKey, sessionRefsEqual } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentSessionMeta, AgentSessionRef, AgentSubagentAssociation, AgentSubagentLink } from '../../../../shared/agentRuntime/types'

export interface AgentSubagentPatch {
  title?: string | null
  description?: string | null
  canCancel?: boolean
  cwd?: string | null
  additionalDirectories?: string[] | null
}

export function applySubagentPatch(current: AgentSubagentAssociation, patch: AgentSubagentPatch): AgentSubagentAssociation {
  const next: AgentSubagentAssociation = { ...current }
  if (patch.title !== undefined) next.title = patch.title === null ? undefined : patch.title
  if (patch.description !== undefined) next.description = patch.description === null ? undefined : patch.description
  if (patch.canCancel !== undefined) next.canCancel = patch.canCancel
  if (patch.cwd !== undefined) next.cwd = patch.cwd === null ? undefined : patch.cwd
  if (patch.additionalDirectories !== undefined) next.additionalDirectories = patch.additionalDirectories === null ? undefined : patch.additionalDirectories
  return next
}

export function upsertSubagentLink(links: readonly AgentSubagentLink[], link: AgentSubagentLink): AgentSubagentLink[] {
  const key = sessionRefKey(link.session)
  const index = links.findIndex((item) => sessionRefKey(item.session) === key)
  if (index < 0) return [...links, link]
  const next = links.slice()
  next[index] = link
  return next
}

export function patchSubagentLink(links: readonly AgentSubagentLink[], ref: AgentSessionRef, patch: AgentSubagentPatch): AgentSubagentLink[] {
  const key = sessionRefKey(ref)
  return links.map((link) => (sessionRefKey(link.session) === key ? { ...link, association: applySubagentPatch(link.association, patch) } : link))
}

/** 仅 detach 视图；子会话会话本身是否继续由 Agent 决定。 */
export function detachSubagentLink(links: readonly AgentSubagentLink[], ref: AgentSessionRef): AgentSubagentLink[] {
  return links.filter((link) => !sessionRefsEqual(link.session, ref))
}

export function linkSessionRefs(links: readonly AgentSubagentLink[]): AgentSessionRef[] {
  return links.map((link) => link.session)
}

export function childSessionRefs(parent: AgentSessionRef, children: readonly AgentSubagentLink[]): AgentSessionRef[] {
  return children.filter((link) => link.session.agentId === parent.agentId && link.session.connectionId === parent.connectionId).map((link) => link.session)
}

export function isChildOf(child: AgentSessionMeta, parent: AgentSessionRef): boolean {
  return child.parent ? sessionRefsEqual(child.parent, parent) : false
}

export interface SubagentDirectorySource {
  cwd?: string
  additionalDirectories?: string[]
}

/** cwd 与 additionalDirectories 各自独立继承：子会话没报就用父会话。 */
export function inheritSubagentDirectories(child: SubagentDirectorySource, parent: SubagentDirectorySource): SubagentDirectorySource {
  return {
    cwd: child.cwd ?? parent.cwd,
    additionalDirectories: child.additionalDirectories ?? parent.additionalDirectories,
  }
}
