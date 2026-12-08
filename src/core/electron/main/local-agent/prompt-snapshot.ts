/** 会话创建时冻结的请求前缀：system prompt 与 tools 一起锁定，之后不再随设置变化。 */
export interface LocalAgentLockedPrompt {
  groupKey: string
  systemPrompt: string
  /** 逐字节保存的工具定义 JSON；应用升级改了描述也不影响当前会话的缓存前缀。 */
  toolsJson: string
  toolsHash: string
  /**
   * 会话创建时冻结的「项目上下文」（项目记忆路径/索引 + 项目根）。
   * 不进 system prompt：作为单独一条 user 消息插在 system 之后，避免连坐 tools 的缓存前缀。
   * 旧快照没有这个字段，归一化为空串（仍用各自冻结的 system prompt）。
   */
  projectContext: string
  shellLabel?: string
  supportsVision: boolean
  browserEnabled: boolean
  /** 页面脚本开关：旧快照缺字段按 true 归一化（与默认一致，避免历史会话被标记为设置变化）。 */
  pageScript: boolean
  allowSubagent: boolean
  createdAt: number
}

/**
 * 线程级冻结快照（v4）：
 * - AGENTS 初始快照只写一次，后续变化走 user 更新块；
 * - locked 保存整个请求前缀；设置/工具/技能变化只对新对话生效；
 * - v4：Shell 从 system 下沉到项目上下文（system 与能力无关，跨项目缓存前缀稳定），
 *   v3 及更早的快照在此升级时丢弃 locked、按新结构重建一次。
 */
export interface LocalAgentPromptSnapshot {
  version: 4
  agentsMdInitialContent: string
  agentsMdInitialHash: string
  /** v1–v3 快照没有符合当前结构的锁定前缀：下一次运行重新冻结一次。 */
  locked: LocalAgentLockedPrompt | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeLocked(value: unknown): LocalAgentLockedPrompt | null {
  if (!isRecord(value)) return null
  if (typeof value.systemPrompt !== 'string' || typeof value.toolsJson !== 'string') return null
  if (typeof value.groupKey !== 'string' || typeof value.toolsHash !== 'string') return null
  return {
    groupKey: value.groupKey,
    systemPrompt: value.systemPrompt,
    toolsJson: value.toolsJson,
    toolsHash: value.toolsHash,
    projectContext: typeof value.projectContext === 'string' ? value.projectContext : '',
    ...(typeof value.shellLabel === 'string' ? { shellLabel: value.shellLabel } : {}),
    supportsVision: value.supportsVision === true,
    browserEnabled: value.browserEnabled === true,
    // 旧快照没有 pageScript：默认 true，与当前默认一致。
    pageScript: value.pageScript !== false,
    allowSubagent: value.allowSubagent !== false,
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
  }
}

/** v1–v3 升级：保留 AGENTS 初始快照，但没有可锁定的前缀，下一次运行重新冻结。 */
export function normalizePromptSnapshot(raw: unknown): LocalAgentPromptSnapshot | null {
  if (!isRecord(raw)) return null
  if (raw.version === 4) {
    if (typeof raw.agentsMdInitialContent !== 'string' || typeof raw.agentsMdInitialHash !== 'string') return null
    return { version: 4, agentsMdInitialContent: raw.agentsMdInitialContent, agentsMdInitialHash: raw.agentsMdInitialHash, locked: normalizeLocked(raw.locked) }
  }
  if (typeof raw.agentsMdInitialContent !== 'string' || typeof raw.agentsMdInitialHash !== 'string') return null
  return { version: 4, agentsMdInitialContent: raw.agentsMdInitialContent, agentsMdInitialHash: raw.agentsMdInitialHash, locked: null }
}

/** 写入锁定前缀：线程初始 AGENTS 快照以磁盘已有值为准，不被调用方传入的当前内容覆盖。 */
export function lockPromptSnapshot(current: LocalAgentPromptSnapshot | null, input: { initialContent: string; initialHash: string; locked: LocalAgentLockedPrompt }): LocalAgentPromptSnapshot {
  return {
    version: 4,
    agentsMdInitialContent: current?.agentsMdInitialContent ?? input.initialContent,
    agentsMdInitialHash: current?.agentsMdInitialHash ?? input.initialHash,
    locked: input.locked,
  }
}
