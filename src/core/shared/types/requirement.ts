/** Requirement pool domain contract: per-project, file-backed work items. */

export type RequirementStatus = 'todo' | 'scheduled' | 'dispatched' | 'verifying' | 'done' | 'dropped'
export type RequirementPriority = 'high' | 'normal' | 'low'
export type RequirementSource = 'manual' | 'transcript' | 'code-ref' | 'imported'
/**
 * Same vocabulary as the agent-history handoff mechanism; `manual` is the degraded path.
 * `local-agent` means the built-in agent started a run and the requirement stores the bound thread id.
 */
export type RequirementDispatchMechanism = 'startup-file' | 'prompt-injection' | 'local-agent' | 'manual'

export interface RequirementLink {
  label: string
  href: string
}

export interface RequirementDispatch {
  agent: string
  targetProjectId: string
  mechanism: RequirementDispatchMechanism
  /** False when the runtime launch failed and the user got the prompt to paste manually. */
  launched: boolean
  /** Context package handed to the agent (also the resume anchor for v1). */
  packagePath: string
  dispatchedAt: number
  /** Built-in agent chat id bound to this dispatch; absent for external CLI dispatches. */
  threadId?: string
}

export interface Requirement {
  id: string
  projectId: string
  title: string
  contentMd: string
  status: RequirementStatus
  priority: RequirementPriority
  tags: string[]
  /** Local midnight timestamp of the planned day; null means unscheduled. */
  scheduledAt: number | null
  source: RequirementSource
  dispatch: RequirementDispatch | null
  createdAt: number
  updatedAt: number
  /** Derived from the standard `[]()` links inside contentMd, never persisted separately. */
  links: RequirementLink[]
  excerpt: string
}

export interface RequirementSummary {
  id: string
  projectId: string
  title: string
  status: RequirementStatus
  priority: RequirementPriority
  tags: string[]
  scheduledAt: number | null
  source: RequirementSource
  excerpt: string
  dispatchAgent: string | null
  dispatchedAt: number | null
  linkCount: number
  createdAt: number
  updatedAt: number
}

export interface RequirementCreatePayload {
  projectId: string
  title: string
  contentMd?: string
  status?: RequirementStatus
  priority?: RequirementPriority
  tags?: string[]
  scheduledAt?: number | null
  /** 排期档位（AI 生成/快捷入口用），主进程按同一套 resolveScheduleAt 落地成时间戳。 */
  scheduleMode?: RequirementScheduleMode
  source?: RequirementSource
  /** Extra markdown appended under the body, used by the "转为需求" capture entries. */
  appendedMd?: string
}

export interface RequirementUpdatePayload {
  projectId: string
  id: string
  patch: {
    title?: string
    contentMd?: string
    status?: RequirementStatus
    priority?: RequirementPriority
    tags?: string[]
    scheduledAt?: number | null
  }
}

export type RequirementScheduleMode = 'today' | 'tonight' | 'tomorrow' | 'dayAfterTomorrow' | 'weekend' | 'clear'

export interface RequirementSchedulePayload {
  projectId: string
  id: string
  mode: RequirementScheduleMode
}

export interface RequirementDispatchPayload {
  projectId: string
  id: string
  agent: string
  targetProjectId?: string
  /** `local-agent` sends into the built-in agent instead of launching an external CLI. */
  via?: 'runtime' | 'local-agent'
  /** Built-in agent thread to continue; empty starts a new chat. */
  threadId?: string
  /** Built-in agent model override; empty uses the active model. */
  modelId?: string
}

export interface RequirementDispatchResult {
  ok: boolean
  requirement: Requirement | null
  /** Always returned, including on failure, so the user can copy and paste it by hand. */
  prompt: string
  packagePath: string
  launched: boolean
  mechanism: RequirementDispatchMechanism
  /** Present when a built-in agent session was created/bound. */
  threadId?: string
  error: string | null
}

export interface RequirementFilesChangedEvent {
  projectId: string
}

/** 生成元信息走哪条通道：模型直连补全、本机 CLI agent 一次性输出，或不调 AI 只按文本规则猜。 */
export type RequirementGenerationSource = 'model' | 'cli' | 'none'

export interface RequirementGenerateMetaRequest {
  projectId: string
  /** 用户在中栏输入框里写的自然语言描述（含已粘贴的图片引用）。 */
  description: string
  source: RequirementGenerationSource
  /** 仅 cli 通道需要：指定 AiRuntimeProfile / Agent 名，缺省用项目默认 agent。 */
  agent?: string
  /** 带上它主进程才登记在途请求，允许用同一 id 取消（abort fetch / kill agent）。 */
  requestId?: string
}

export interface RequirementGeneratedMeta {
  title: string
  priority: RequirementPriority
  tags: string[]
  /** 只给排期档位，不给具体时间戳，交给 resolveScheduleAt 落地。 */
  scheduleMode: RequirementScheduleMode | null
  /** 模型自评的一句话理由，展示在卡片上方便用户判断要不要改。 */
  reason: string | null
}

export interface RequirementGenerateMetaResult {
  ok: boolean
  meta: RequirementGeneratedMeta | null
  /** 失败原因（未配置、超时、非法 JSON…），供失败区提示与重试。 */
  error: string | null
  /** 通道没跑通时按纯文本规则猜出的标题/优先级/排期，供失败区预填，不代表生成成功。 */
  fallback: RequirementGeneratedMeta | null
  /** 通道有返回但没解析成功时的 AI 原始输出，供失败区展示让用户挑内容。 */
  raw: string | null
  source: RequirementGenerationSource
  durationMs: number
}
