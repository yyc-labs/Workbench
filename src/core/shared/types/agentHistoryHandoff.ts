/**
 * Handoff contracts (plan 20 stage 7, D11/v2 ⑧).
 *
 * DELIVERED ≠ LOADED: delivery means the context package reached the target
 * runtime; loading means the target agent verifiably received it. States that
 * cannot be verified show as "awaiting confirmation" — never assumed success.
 */
export type AgentHistoryHandoffMode = 'focused' | 'full'

/** How the package reaches the target CLI (per-CLI verified matrix). */
export type AgentHistoryHandoffMechanism = 'prompt-injection' | 'startup-file' | 'manual'

export type AgentHistoryHandoffStatus = 'pending' | 'delivered' | 'loaded' | 'confirmed' | 'failed'

export interface AgentHistoryHandoffCreateArgs {
  sourceProjectId: string
  sourceSessionKey: string
  /** Builtin or custom provider id. */
  targetAgent: string
  targetProjectId: string
  mode: AgentHistoryHandoffMode
  note?: string
  /** 目标 CLI 是否以免确认（自动批准工具调用）方式启动；默认 false = 沿用交互式确认。 */
  autoApprove?: boolean
  /** 手动转交：只打包并落 manual 记录，不拉起终端——给桌面端目标复制加载提示用。 */
  manual?: boolean
  /**
   * 手动转交的包内容形态：digest = 8KB 摘要（默认），full = 完整会话正文。
   * 只影响包文件，剪贴板里始终是同一段加载提示。
   */
  transcript?: 'digest' | 'full'
}

export interface AgentHistoryHandoffRecord {
  id: string
  createdAt: string
  sourceProjectId: string
  sourceSessionKey: string
  sourceAgent: string
  sourceTitle: string | null
  targetAgent: string
  targetProjectId: string
  mode: AgentHistoryHandoffMode
  mechanism: AgentHistoryHandoffMechanism
  status: AgentHistoryHandoffStatus
  /** Context package file path (written under userData/agent-history/handoff/). */
  packagePath: string | null
  /**
   * 交付时实际注入的加载提示（含 `[#hnd-*]` 锚点与包路径）。
   * 桌面端目标收不到终端拉起，用户可复制这段自行粘贴；历史记录可能为空。
   */
  loadPrompt?: string
  note?: string
  /** 拉起目标 CLI 时是否给了免确认授权（与创建时的勾选一致，供事后审计）。 */
  autoApprove?: boolean
}

/**
 * 按转交记录 id 读回上下文包（渲染层只给 id，路径由主进程从记录里取，
 * 避免把任意文件读取口子交给会话文本里的那串路径）。
 */
export type AgentHistoryHandoffPackageResult = { ok: true; path: string; content: string } | { ok: false; reason: 'INVALID_ID' | 'RECORD_NOT_FOUND' | 'FILE_NOT_FOUND' | 'READ_FAILED' }
