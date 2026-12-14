/**
 * Agent 页面「上次打开的会话」记忆：项目页按项目存 threadId，全局 Agents 页存项目+会话。
 * 只写 localStorage；恢复时由页面校验会话仍存在，失效即清掉记录。
 */
const PROJECT_THREAD_KEY_PREFIX = 'app:agent-current-thread:'
const GLOBAL_THREAD_STORAGE_KEY = 'app:agents-current-thread'
/** 新建对话时上次显式选择的 Agent：'native' 或 ACP agentId。 */
const PICKED_AGENT_STORAGE_KEY = 'app:agents-picked-agent'

export type StoredAgentThread = { projectId: string; threadId: string }

function readString(key: string): string | null {
  try {
    const value = window.localStorage.getItem(key)
    return value?.trim() ? value : null
  } catch {
    return null
  }
}

function writeString(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

function removeString(key: string): void {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // 同上
  }
}

function projectThreadKey(projectId: string): string {
  return `${PROJECT_THREAD_KEY_PREFIX}${projectId}`
}

export function readStoredProjectThreadId(projectId: string): string | null {
  return readString(projectThreadKey(projectId))
}

export function writeStoredProjectThreadId(projectId: string, threadId: string): void {
  writeString(projectThreadKey(projectId), threadId)
}

export function clearStoredProjectThreadId(projectId: string): void {
  removeString(projectThreadKey(projectId))
}

export function readStoredGlobalThread(): StoredAgentThread | null {
  const raw = readString(GLOBAL_THREAD_STORAGE_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAgentThread>
    if (typeof parsed.projectId !== 'string' || typeof parsed.threadId !== 'string') return null
    if (!parsed.projectId || !parsed.threadId) return null
    return { projectId: parsed.projectId, threadId: parsed.threadId }
  } catch {
    return null
  }
}

export function writeStoredGlobalThread(thread: StoredAgentThread): void {
  writeString(GLOBAL_THREAD_STORAGE_KEY, JSON.stringify(thread))
}

export function clearStoredGlobalThread(): void {
  removeString(GLOBAL_THREAD_STORAGE_KEY)
}

/** 新建对话默认目标：用户上次显式选择的 Agent。 */
export function readStoredPickedAgent(): string | null {
  return readString(PICKED_AGENT_STORAGE_KEY)
}

export function writeStoredPickedAgent(agentId: string | null): void {
  if (agentId) writeString(PICKED_AGENT_STORAGE_KEY, agentId)
  else removeString(PICKED_AGENT_STORAGE_KEY)
}
