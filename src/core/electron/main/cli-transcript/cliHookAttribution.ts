import type { AgentHookEnvelope } from '../../../shared/types'

/**
 * 把 Agent Hook 的 SessionStart / SessionEnd 事件翻译成项目→会话归属动作。
 * 纯函数：不依赖 store，便于单测；由 service 层应用到 CliTranscriptStore。
 *
 * 归属依据：Hook 的 cwd 经 findTranscriptImportProject 映射到 projectId（由调用方注入 mapper），
 * sessionId 即 Agent 会话 id（对应 transcript 文件内容里的 sessionId）。
 */
export type AttributionAction = { type: 'start'; projectId: string; sessionId: string; cwd?: string } | { type: 'end'; projectId: string; sessionId: string }

export function attributionFromHook(event: AgentHookEnvelope, mapCwdToProjectId: (cwd: string) => string | undefined): AttributionAction | null {
  const sessionId = event.sessionId
  if (!sessionId) return null
  const cwd = event.cwd
  const projectId = cwd ? mapCwdToProjectId(cwd) : undefined
  if (!projectId) return null

  switch (event.canonicalEvent) {
    case 'session-start':
      return { type: 'start', projectId, sessionId, cwd }
    case 'session-end':
      return { type: 'end', projectId, sessionId }
    default:
      return null
  }
}
