import { randomBytes } from 'node:crypto'
import { buildExcerpt, extractRequirementLinks } from '../../../shared/requirement/requirement.frontmatter'
import { buildRequirementId, buildRequirementPrompt, canMoveRequirementStatus, isSafeRequirementId, requirementFilePath, resolveScheduleAt } from '../../../shared/requirement/requirement.rules'
import type { AppConfig } from '../../../shared/types'
import type {
  Requirement,
  RequirementCreatePayload,
  RequirementDispatchMechanism,
  RequirementDispatchPayload,
  RequirementDispatchResult,
  RequirementGenerateMetaRequest,
  RequirementGenerateMetaResult,
  RequirementScheduleMode,
  RequirementStatus,
  RequirementSummary,
  RequirementUpdatePayload,
} from '../../../shared/types/requirement'
import { cancelRequirementGenerate, generateRequirementMeta } from './requirementGenerate'
import type { RequirementRepository } from './requirementRepository'

export interface RequirementServiceDependencies {
  repository: RequirementRepository
  getProjectPathById: (projectId: string) => string | null
  listProjects: () => Array<{ projectId: string; projectPath: string }>
  /** 生成元信息要读 AI 提交配置与本机 Agent 配置，没有它就没有生成通道。 */
  loadConfig: () => AppConfig
  /** Same delivery chain as the agent-history handoff; absent means manual-only dispatch. */
  startTargetRuntime?: (input: { projectId: string; agent: string; initialPrompt: string }) => Promise<boolean>
  /** Built-in agent dispatch: starts a local run and returns the chat id we bind to the requirement. */
  startLocalAgentRun?: (input: { projectId: string; threadId?: string; modelId?: string; prompt: string }) => Promise<{ ok: true; threadId: string } | { ok: false; error: string }>
  emitFilesChanged: (projectId: string) => void
}

export interface RequirementService {
  list: (projectId: string) => Promise<RequirementSummary[]>
  listAll: () => Promise<Array<{ projectId: string; summaries: RequirementSummary[] }>>
  get: (projectId: string, id: string) => Promise<Requirement | null>
  create: (payload: RequirementCreatePayload) => Promise<Requirement>
  update: (payload: RequirementUpdatePayload) => Promise<Requirement>
  remove: (projectId: string, id: string) => Promise<boolean>
  setStatus: (args: { projectId: string; id: string; status: RequirementStatus }) => Promise<Requirement>
  schedule: (args: { projectId: string; id: string; mode: RequirementScheduleMode }) => Promise<Requirement>
  previewPrompt: (projectId: string, id: string) => Promise<string>
  dispatch: (payload: RequirementDispatchPayload) => Promise<RequirementDispatchResult>
  /** 中栏输入框的元信息生成：通道失败不 throw，交由失败区决定重试还是手填。 */
  generateMeta: (request: RequirementGenerateMetaRequest) => Promise<RequirementGenerateMetaResult>
  /** 取消在途生成（abort fetch / kill agent）；没有这个请求时返回 false。 */
  cancelGenerateMeta: (requestId: string) => boolean
  requirementsDirPath: (projectId: string) => string
  /** Null when the project was removed from config — callers skip watching then. */
  projectPathFor: (projectId: string) => string | null
}

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 } as const
const CLOSED_RANK: Partial<Record<RequirementStatus, number>> = { done: 1, dropped: 2 }

function toSummary(requirement: Requirement): RequirementSummary {
  return {
    id: requirement.id,
    projectId: requirement.projectId,
    title: requirement.title,
    status: requirement.status,
    priority: requirement.priority,
    tags: requirement.tags,
    scheduledAt: requirement.scheduledAt,
    source: requirement.source,
    excerpt: requirement.excerpt,
    dispatchAgent: requirement.dispatch?.agent ?? null,
    dispatchedAt: requirement.dispatch?.dispatchedAt ?? null,
    linkCount: requirement.links.length,
    createdAt: requirement.createdAt,
    updatedAt: requirement.updatedAt,
  }
}

/** Links and excerpt are derived columns of the body, recomputed before every write. */
function withDerived(requirement: Requirement): Requirement {
  return { ...requirement, links: extractRequirementLinks(requirement.contentMd), excerpt: buildExcerpt(requirement.contentMd) }
}

function requirementIdSeed(): string {
  return randomBytes(3).toString('hex')
}

function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const seen = new Set<string>()
  for (const tag of tags) {
    if (typeof tag !== 'string') continue
    const trimmed = tag.trim()
    if (trimmed) seen.add(trimmed)
  }
  return [...seen].slice(0, 12)
}

/** Open items first, then by planned date, then priority, then recency. */
function sortSummaries(summaries: RequirementSummary[]): RequirementSummary[] {
  return [...summaries].sort((a, b) => {
    const closedDelta = (CLOSED_RANK[a.status] ?? 0) - (CLOSED_RANK[b.status] ?? 0)
    if (closedDelta !== 0) return closedDelta
    if (a.scheduledAt !== b.scheduledAt) {
      if (a.scheduledAt === null) return 1
      if (b.scheduledAt === null) return -1
      return a.scheduledAt - b.scheduledAt
    }
    if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    return b.updatedAt - a.updatedAt
  })
}

/** Keep the status lane and the planned date in agreement; never undo a decision the user just made. */
function reconcileStatusAndSchedule(status: RequirementStatus, scheduledAt: number | null): RequirementStatus {
  if (status === 'done' || status === 'dropped' || status === 'dispatched' || status === 'verifying') return status
  if (scheduledAt !== null && status === 'todo') return 'scheduled'
  if (scheduledAt === null && status === 'scheduled') return 'todo'
  return status
}

export function createRequirementService(deps: RequirementServiceDependencies): RequirementService {
  function resolveProjectPath(projectId: string): string {
    const projectPath = deps.getProjectPathById(projectId)
    if (!projectPath) throw new Error(`Project ${projectId} is not registered.`)
    return projectPath
  }

  async function requireOne(projectId: string, id: string): Promise<{ requirement: Requirement; projectPath: string }> {
    if (!isSafeRequirementId(id)) throw new Error('Invalid requirement id.')
    const projectPath = resolveProjectPath(projectId)
    const existing = await deps.repository.get(projectPath, id)
    if (!existing) throw new Error('Requirement not found.')
    return { requirement: { ...existing, projectId }, projectPath }
  }

  /** Same title created twice must not overwrite the first file. */
  async function allocateId(projectPath: string, title: string): Promise<string> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const candidate = buildRequirementId(title, requirementIdSeed())
      if (!(await deps.repository.get(projectPath, candidate))) return candidate
    }
    return buildRequirementId(title, requirementIdSeed() + randomBytes(2).toString('hex'))
  }

  async function persist(requirement: Requirement): Promise<Requirement> {
    const next = withDerived(requirement)
    await deps.repository.save(resolveProjectPath(next.projectId), next)
    return next
  }

  return {
    list: async (projectId) => {
      const items = await deps.repository.list(resolveProjectPath(projectId))
      return sortSummaries(items.map((item) => toSummary({ ...item, projectId })))
    },

    listAll: async () => {
      const groups: Array<{ projectId: string; summaries: RequirementSummary[] }> = []
      for (const project of deps.listProjects()) {
        const items = await deps.repository.list(project.projectPath)
        const summaries = sortSummaries(items.map((item) => toSummary({ ...item, projectId: project.projectId })))
        if (summaries.length > 0) groups.push({ projectId: project.projectId, summaries })
      }
      return groups
    },

    get: async (projectId, id) => {
      if (!isSafeRequirementId(id)) return null
      const existing = await deps.repository.get(resolveProjectPath(projectId), id)
      return existing ? { ...existing, projectId } : null
    },

    create: async (payload) => {
      const title = payload.title.trim()
      if (!title) throw new Error('Requirement title is required.')
      const projectPath = resolveProjectPath(payload.projectId)
      await deps.repository.ensureStorage(projectPath)
      const now = Date.now()
      const scheduledAt = payload.scheduledAt ?? (payload.scheduleMode && payload.scheduleMode !== 'clear' ? resolveScheduleAt(payload.scheduleMode) : null)
      const requirement: Requirement = {
        id: await allocateId(projectPath, title),
        projectId: payload.projectId,
        title,
        contentMd: [payload.contentMd?.trim(), payload.appendedMd?.trim()].filter(Boolean).join('\n\n'),
        status: reconcileStatusAndSchedule(payload.status ?? 'todo', scheduledAt),
        priority: payload.priority ?? 'normal',
        tags: normalizeTags(payload.tags),
        scheduledAt,
        source: payload.source ?? 'manual',
        dispatch: null,
        createdAt: now,
        updatedAt: now,
        links: [],
        excerpt: '',
      }
      const saved = await persist(requirement)
      deps.emitFilesChanged(payload.projectId)
      return saved
    },

    update: async (payload) => {
      const { requirement } = await requireOne(payload.projectId, payload.id)
      const next: Requirement = { ...requirement }
      if (typeof payload.patch.title === 'string' && payload.patch.title.trim()) next.title = payload.patch.title.trim()
      if (typeof payload.patch.contentMd === 'string') next.contentMd = payload.patch.contentMd
      if (Array.isArray(payload.patch.tags)) next.tags = normalizeTags(payload.patch.tags)
      if ('scheduledAt' in payload.patch) next.scheduledAt = payload.patch.scheduledAt ?? null
      if (payload.patch.priority) next.priority = payload.patch.priority
      if (payload.patch.status && payload.patch.status !== requirement.status) {
        if (!canMoveRequirementStatus(requirement.status, payload.patch.status)) {
          throw new Error(`Cannot move a requirement from ${requirement.status} to ${payload.patch.status}.`)
        }
        next.status = payload.patch.status
      }
      next.status = reconcileStatusAndSchedule(next.status, next.scheduledAt)
      next.updatedAt = Date.now()
      const saved = await persist(next)
      deps.emitFilesChanged(payload.projectId)
      return saved
    },

    remove: async (projectId, id) => {
      const removed = await deps.repository.remove(resolveProjectPath(projectId), id)
      if (removed) deps.emitFilesChanged(projectId)
      return removed
    },

    setStatus: async ({ projectId, id, status }) => {
      const { requirement } = await requireOne(projectId, id)
      if (!canMoveRequirementStatus(requirement.status, status)) {
        throw new Error(`Cannot move a requirement from ${requirement.status} to ${status}.`)
      }
      return await persist({ ...requirement, status, updatedAt: Date.now() })
    },

    schedule: async ({ projectId, id, mode }) => {
      const { requirement } = await requireOne(projectId, id)
      const scheduledAt = resolveScheduleAt(mode)
      return await persist({
        ...requirement,
        scheduledAt,
        status: reconcileStatusAndSchedule(requirement.status, scheduledAt),
        updatedAt: Date.now(),
      })
    },

    previewPrompt: async (projectId, id) => {
      const { requirement, projectPath } = await requireOne(projectId, id)
      return buildRequirementPrompt(requirement, deps.repository.dirPath(projectPath))
    },

    dispatch: async (payload) => {
      const { requirement, projectPath } = await requireOne(payload.projectId, payload.id)
      const targetProjectId = payload.targetProjectId || payload.projectId
      const dirPath = deps.repository.dirPath(projectPath)
      const packagePath = requirementFilePath(dirPath, requirement.id)
      const prompt = buildRequirementPrompt(requirement, dirPath)

      let launched = false
      let error: string | null = null
      let threadId: string | undefined
      if (payload.via === 'local-agent') {
        // Built-in agent: no external process and no handoff file — the run is the delivery,
        // and its chat id becomes the requirement's binding target.
        if (deps.startLocalAgentRun) {
          try {
            const result = await deps.startLocalAgentRun({ projectId: targetProjectId, threadId: payload.threadId, modelId: payload.modelId, prompt })
            launched = result.ok
            if (result.ok) threadId = result.threadId
            else error = result.error
          } catch (dispatchError) {
            error = dispatchError instanceof Error ? dispatchError.message : String(dispatchError)
          }
        } else {
          error = 'Built-in agent runtime is unavailable; copy the prompt instead.'
        }
      } else if (deps.startTargetRuntime) {
        try {
          launched = await deps.startTargetRuntime({ projectId: targetProjectId, agent: payload.agent, initialPrompt: prompt })
        } catch (dispatchError) {
          error = dispatchError instanceof Error ? dispatchError.message : String(dispatchError)
        }
      } else {
        error = 'Runtime launcher is unavailable; copy the prompt instead.'
      }
      if (!launched && !error) error = 'Runtime did not start; copy the prompt instead.'

      // External CLI keeps prompt-injection semantics; the built-in agent binds its chat id instead.
      const mechanism: RequirementDispatchMechanism = launched ? (payload.via === 'local-agent' ? 'local-agent' : 'prompt-injection') : 'manual'
      const saved = await persist({
        ...requirement,
        status: launched ? 'dispatched' : requirement.status,
        dispatch: { agent: payload.agent, targetProjectId, mechanism, launched, packagePath, dispatchedAt: Date.now(), ...(threadId ? { threadId } : {}) },
        updatedAt: Date.now(),
      })

      return { ok: launched, requirement: saved, prompt, packagePath, launched, mechanism: saved.dispatch?.mechanism ?? 'manual', ...(threadId ? { threadId } : {}), error }
    },

    generateMeta: async (request) => await generateRequirementMeta({ loadConfig: deps.loadConfig, getProjectPathById: deps.getProjectPathById }, request),

    cancelGenerateMeta: (requestId) => cancelRequirementGenerate(requestId),

    requirementsDirPath: (projectId) => deps.repository.dirPath(resolveProjectPath(projectId)),
    projectPathFor: (projectId) => deps.getProjectPathById(projectId),
  }
}
