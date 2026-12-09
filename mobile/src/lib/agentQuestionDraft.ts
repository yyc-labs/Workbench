/**
 * 提问面板的作答进度按审批 id 落本地存储：卡片重新挂载（切会话、网页/App 重载）后能接着选。
 * 形状与桌面 `hooks/useAgentDraft.ts` 的 `AgentQuestionDraft` 一致，两端语义同源。
 */
const PREFIX = 'workbenchRemote.agent-question-draft:'
/** 只留最近这些条：答完就删，但被别处答掉/过期的会留下，别让本地存储慢慢变脏。 */
const MAX_DRAFTS = 20

export type AgentQuestionAnswerDraft = { selected: string[]; draft: string }

export type AgentQuestionDraft = {
  /** 当前步骤：0..题数-1 是题目，等于题数时是末尾的「补充」步骤。 */
  index: number
  answers: AgentQuestionAnswerDraft[]
  /** 补充步骤里单独写下的一句话：不属于任何一题，提交时随审批结果一起交给 Agent。 */
  supplement?: string
}

function draftKey(approvalId: string): string {
  return `${PREFIX}${approvalId}`
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** 题数对不上就当没有存档：提问内容变了，旧进度不能套到新题上。 */
export function readAgentQuestionDraft(approvalId: string, questionCount: number): AgentQuestionDraft | null {
  const raw = readRaw(draftKey(approvalId))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<AgentQuestionDraft>
    if (!Array.isArray(parsed.answers) || parsed.answers.length !== questionCount) return null
    const answers = parsed.answers.map((answer) => ({
      selected: Array.isArray(answer?.selected) ? answer.selected.filter((item): item is string => typeof item === 'string') : [],
      draft: typeof answer?.draft === 'string' ? answer.draft : '',
    }))
    const index = typeof parsed.index === 'number' && parsed.index >= 0 && parsed.index <= questionCount ? parsed.index : 0
    // 补充那句话与题数无关：只要是非空字符串就还原。
    const supplement = typeof parsed.supplement === 'string' && parsed.supplement.trim() ? parsed.supplement : undefined
    return { index, answers, ...(supplement === undefined ? {} : { supplement }) }
  } catch {
    return null
  }
}

export function writeAgentQuestionDraft(approvalId: string, draft: AgentQuestionDraft): void {
  const key = draftKey(approvalId)
  try {
    localStorage.setItem(key, JSON.stringify({ ...draft, at: Date.now() }))
  } catch {
    // 隐私模式或配额已满：放弃持久化，不影响当前作答。
    return
  }
  pruneDrafts(key)
}

export function clearAgentQuestionDraft(approvalId: string): void {
  try {
    localStorage.removeItem(draftKey(approvalId))
  } catch {
    // 忽略：删不掉也不影响提交本身。
  }
}

/** 超出上限时按写入时间淘汰最旧的存档；刚写的那条永远保留。 */
function pruneDrafts(currentKey: string): void {
  try {
    const entries: { key: string; at: number }[] = []
    for (let position = 0; position < localStorage.length; position += 1) {
      const key = localStorage.key(position)
      if (!key || !key.startsWith(PREFIX)) continue
      let at = 0
      try {
        at = Number((JSON.parse(readRaw(key) ?? '{}') as { at?: number }).at ?? 0)
      } catch {
        at = 0
      }
      entries.push({ key, at })
    }
    if (entries.length <= MAX_DRAFTS) return
    entries.sort((left, right) => right.at - left.at)
    for (const entry of entries.slice(MAX_DRAFTS)) {
      if (entry.key === currentKey) continue
      localStorage.removeItem(entry.key)
    }
  } catch {
    // 清理失败不影响写入本身。
  }
}
