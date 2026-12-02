import { useEffect, useRef, useState } from 'react'

/** 未发送的输入按「项目 + 会话」分桶保存在本地存储：应用退出、窗口重开、界面重载都能接着写。 */
const COMPOSER_DRAFT_PREFIX = 'yworkbench:agent-composer-draft:'
/** 提问面板的作答进度按审批 id 保存：同一张问题卡重新挂载后能接着选。 */
const QUESTION_DRAFT_PREFIX = 'yworkbench:agent-question-draft:'

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式或配额已满时放弃持久化，不影响输入本身。
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

export function agentComposerDraftKey(projectId: string, threadId: string | null | undefined): string {
  return `${COMPOSER_DRAFT_PREFIX}${projectId}:${threadId ?? 'new'}`
}

function readComposerDraft(key: string): string {
  return safeGet(key) ?? ''
}

function writeComposerDraft(key: string, value: string): void {
  if (value) safeSet(key, value)
  else safeRemove(key)
}

/** 发送成功即删除草稿：不等输入框的 250ms 防抖，避免窗口立刻关闭时残留。 */
export function clearAgentComposerDraft(key: string): void {
  safeRemove(key)
}

/** 切换会话时载入该会话自己的草稿；输入停顿 250ms 后落盘，发送清空即删除。 */
export function useAgentComposerDraft(key: string): readonly [string, (value: string) => void] {
  const [value, setValue] = useState(() => readComposerDraft(key))
  const loadedKeyRef = useRef(key)

  useEffect(() => {
    if (loadedKeyRef.current === key) return
    loadedKeyRef.current = key
    setValue(readComposerDraft(key))
  }, [key])

  useEffect(() => {
    const timer = setTimeout(() => writeComposerDraft(key, value), 250)
    return () => clearTimeout(timer)
  }, [key, value])

  return [value, setValue] as const
}

export interface AgentQuestionAnswerDraft {
  selected: string[]
  draft: string
}

export interface AgentQuestionDraft {
  index: number
  answers: AgentQuestionAnswerDraft[]
}

function questionDraftKey(approvalId: string): string {
  return `${QUESTION_DRAFT_PREFIX}${approvalId}`
}

/** 题数对不上（新的提问复用旧 id 不可能发生，防御多窗口时序）就当没有存档。 */
export function readAgentQuestionDraft(approvalId: string, questionCount: number): AgentQuestionDraft | null {
  const raw = safeGet(questionDraftKey(approvalId))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<AgentQuestionDraft>
    if (!Array.isArray(parsed.answers) || parsed.answers.length !== questionCount) return null
    const answers = parsed.answers.map((answer) => ({
      selected: Array.isArray(answer?.selected) ? answer.selected.filter((item): item is string => typeof item === 'string') : [],
      draft: typeof answer?.draft === 'string' ? answer.draft : '',
    }))
    const index = typeof parsed.index === 'number' && parsed.index >= 0 && parsed.index < questionCount ? parsed.index : 0
    return { index, answers }
  } catch {
    return null
  }
}

export function writeAgentQuestionDraft(approvalId: string, draft: AgentQuestionDraft): void {
  safeSet(questionDraftKey(approvalId), JSON.stringify(draft))
}

export function clearAgentQuestionDraft(approvalId: string): void {
  safeRemove(questionDraftKey(approvalId))
}
