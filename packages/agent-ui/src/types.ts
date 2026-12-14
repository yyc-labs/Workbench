/** 展示层的最小结构类型：桌面 LocalAgent* 与移动端 ChatMessage 都按结构兼容。 */

export type AgentUiRunStatus = 'queued' | 'running' | 'waiting-approval' | 'retrying' | 'success' | 'failed' | 'cancelled' | 'undone' | 'stalled'

export type AgentUiToolSource = 'builtin' | 'app' | 'external'

export type AgentUiToolStatus = 'running' | 'success' | 'failed' | 'rejected' | 'waiting-approval' | 'interrupted'

export type AgentUiPlanStatus = 'pending' | 'in_progress' | 'done'

export type AgentUiPlanItem = { content: string; status: AgentUiPlanStatus }

export type AgentUiToolParam = { name: string; value: string }

export type AgentUiUsageSummary = {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  cacheWriteInputTokens: number
  calls: number
}

export type AgentUiSubagentInfo = {
  callId: string
  goal: string
  depth: number
  steps: number
  currentTool?: string
  status: 'running' | 'success' | 'failed' | 'cancelled' | 'stalled' | 'timeout'
  usage?: AgentUiUsageSummary
  transcriptPath?: string
}

export type AgentUiToolInfo = {
  callId: string
  name: string
  source: AgentUiToolSource
  /** ACP 工具类别（execute / read / edit / ...）；本地工具为空。 */
  kind?: string
  status: AgentUiToolStatus
  summary?: string
  detail?: string
  target?: string
  params?: AgentUiToolParam[]
  durationMs?: number
  exitCode?: number | null
  errorCode?: string
  shell?: string
  plan?: AgentUiPlanItem[]
  imagePath?: string
  imageMimeType?: string
  imageWidth?: number
  imageHeight?: number
  imageLabel?: string
  subagent?: AgentUiSubagentInfo
}

export type AgentUiToolStream = {
  name: string
  arguments: number
  callId?: string
  target?: string
  params?: AgentUiToolParam[]
}

export type AgentUiImageAttachment = {
  id: string
  name: string
  mimeType: string
  width: number
  height: number
  path?: string
  dataUrl?: string
}

export type AgentUiFileAttachment = {
  id: string
  name: string
  path: string
  relativePath: string | null
  size?: number
  kind?: 'file' | 'directory'
}

export type AgentUiContextNote = {
  id: string
  kind: 'browser-tab' | 'browser-annotation' | 'other'
  title: string
  text: string
}

export type AgentUiMessage = {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  at: number
  attachments?: AgentUiImageAttachment[]
  files?: AgentUiFileAttachment[]
  contextNotes?: AgentUiContextNote[]
  tool?: AgentUiToolInfo
  reasoning?: string
  stream?: AgentUiToolStream
  pending?: boolean
  compressSummary?: string
}
