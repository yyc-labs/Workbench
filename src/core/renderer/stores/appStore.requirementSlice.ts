import type { StateCreator } from 'zustand'
import type { RequirementDispatchConfig } from '../../shared/types'
import type { Requirement, RequirementDispatchPayload, RequirementSummary } from '../../shared/types/requirement'
import type { AppState } from './appStore.types'

export type RequirementSlice = Pick<
  AppState,
  | 'requirementSummariesByProjectId'
  | 'requirementListStatusByProjectId'
  | 'requirementDetails'
  | 'activeRequirementIdByProjectId'
  | 'requirementError'
  | 'requirementBusyId'
  | 'loadProjectRequirements'
  | 'openRequirement'
  | 'closeRequirement'
  | 'createRequirement'
  | 'updateRequirement'
  | 'removeRequirement'
  | 'setRequirementStatus'
  | 'scheduleRequirement'
  | 'dispatchRequirement'
  | 'applyRequirementFilesChanged'
  | 'setRequirementDispatchDefaultAgent'
  | 'setRequirementComposerSource'
  | 'generateRequirementMeta'
>

const MAX_CACHED_REQUIREMENTS = 24

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function detailKey(projectId: string, id: string): string {
  return `${projectId}:${id}`
}

function upsertSummary(summaries: RequirementSummary[], requirement: Requirement): RequirementSummary[] {
  const summary: RequirementSummary = {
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
  const next = [summary, ...summaries.filter((item) => item.id !== summary.id)]
  // Keep whatever order the main process returned for untouched rows.
  return next
}

function pruneDetails(details: Record<string, Requirement>): Record<string, Requirement> {
  const entries = Object.entries(details)
  if (entries.length <= MAX_CACHED_REQUIREMENTS) return details
  const trimmed = entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_CACHED_REQUIREMENTS)
  return Object.fromEntries(trimmed)
}

/** config 里的 requirementDispatch 是整体覆盖，写一个字段要带上另一个，避免互相抹掉。 */
async function persistRequirementDispatch(set: (partial: Partial<AppState>) => void, get: () => AppState, patch: RequirementDispatchConfig): Promise<void> {
  const current = get().config.requirementDispatch ?? {}
  const updated = await window.electronAPI.setConfig({ requirementDispatch: { ...current, ...patch } })
  set({ config: { ...get().config, requirementDispatch: updated.requirementDispatch } })
}

/** 需求本体是项目里的 md 文件；store 只镜像列表与详情缓存，写动作一律用主进程返回结果覆盖本地。 */
export const createRequirementActionsSlice: StateCreator<AppState, [], [], RequirementSlice> = (set, get) => ({
  requirementSummariesByProjectId: {},
  requirementListStatusByProjectId: {},
  requirementDetails: {},
  activeRequirementIdByProjectId: {},
  requirementError: null,
  requirementBusyId: null,

  loadProjectRequirements: async (projectId) => {
    set((state) => ({ requirementListStatusByProjectId: { ...state.requirementListStatusByProjectId, [projectId]: 'loading' } }))
    try {
      const summaries = await window.electronAPI.listProjectRequirements(projectId)
      set((state) => ({
        requirementSummariesByProjectId: { ...state.requirementSummariesByProjectId, [projectId]: summaries },
        requirementListStatusByProjectId: { ...state.requirementListStatusByProjectId, [projectId]: 'ready' },
        requirementError: null,
      }))
    } catch (error) {
      set((state) => ({
        requirementListStatusByProjectId: { ...state.requirementListStatusByProjectId, [projectId]: 'error' },
        requirementError: errorMessage(error),
      }))
    }
  },

  openRequirement: async (projectId, id) => {
    set((state) => ({ activeRequirementIdByProjectId: { ...state.activeRequirementIdByProjectId, [projectId]: id } }))
    const cached = get().requirementDetails[detailKey(projectId, id)]
    if (cached) return cached
    try {
      const requirement = await window.electronAPI.getRequirement(projectId, id)
      if (!requirement) return null
      set((state) => ({ requirementDetails: pruneDetails({ ...state.requirementDetails, [detailKey(projectId, id)]: requirement }) }))
      return requirement
    } catch (error) {
      set({ requirementError: errorMessage(error) })
      return null
    }
  },

  closeRequirement: (projectId) => set((state) => ({ activeRequirementIdByProjectId: { ...state.activeRequirementIdByProjectId, [projectId]: undefined } })),

  createRequirement: async (payload) => {
    try {
      const requirement = await window.electronAPI.createRequirement(payload)
      set((state) => ({
        requirementSummariesByProjectId: {
          ...state.requirementSummariesByProjectId,
          [payload.projectId]: upsertSummary(state.requirementSummariesByProjectId[payload.projectId] ?? [], requirement),
        },
        requirementDetails: { ...state.requirementDetails, [detailKey(payload.projectId, requirement.id)]: requirement },
        activeRequirementIdByProjectId: { ...state.activeRequirementIdByProjectId, [payload.projectId]: requirement.id },
        requirementError: null,
      }))
      return requirement
    } catch (error) {
      set({ requirementError: errorMessage(error) })
      return null
    }
  },

  updateRequirement: async (payload) => {
    set({ requirementBusyId: payload.id })
    try {
      const requirement = await window.electronAPI.updateRequirement(payload)
      set((state) => ({
        requirementSummariesByProjectId: {
          ...state.requirementSummariesByProjectId,
          [payload.projectId]: upsertSummary(state.requirementSummariesByProjectId[payload.projectId] ?? [], requirement),
        },
        requirementDetails: { ...state.requirementDetails, [detailKey(payload.projectId, requirement.id)]: requirement },
        requirementError: null,
        requirementBusyId: null,
      }))
      return requirement
    } catch (error) {
      set({ requirementError: errorMessage(error), requirementBusyId: null })
      return null
    }
  },

  removeRequirement: async (projectId, id) => {
    try {
      const removed = await window.electronAPI.deleteRequirement(projectId, id)
      if (removed) {
        set((state) => {
          const details = { ...state.requirementDetails }
          delete details[detailKey(projectId, id)]
          return {
            requirementSummariesByProjectId: {
              ...state.requirementSummariesByProjectId,
              [projectId]: (state.requirementSummariesByProjectId[projectId] ?? []).filter((item) => item.id !== id),
            },
            requirementDetails: details,
            activeRequirementIdByProjectId: { ...state.activeRequirementIdByProjectId, [projectId]: undefined },
          }
        })
      }
      return removed
    } catch (error) {
      set({ requirementError: errorMessage(error) })
      return false
    }
  },

  setRequirementStatus: async (projectId, id, status) => {
    return await get().updateRequirement({ projectId, id, patch: { status } })
  },

  scheduleRequirement: async (projectId, id, mode) => {
    set({ requirementBusyId: id })
    try {
      const requirement = await window.electronAPI.scheduleRequirement({ projectId, id, mode })
      set((state) => ({
        requirementSummariesByProjectId: {
          ...state.requirementSummariesByProjectId,
          [projectId]: upsertSummary(state.requirementSummariesByProjectId[projectId] ?? [], requirement),
        },
        requirementDetails: { ...state.requirementDetails, [detailKey(projectId, id)]: requirement },
        requirementError: null,
        requirementBusyId: null,
      }))
      return requirement
    } catch (error) {
      set({ requirementError: errorMessage(error), requirementBusyId: null })
      return null
    }
  },

  dispatchRequirement: async (payload: RequirementDispatchPayload) => {
    set({ requirementBusyId: payload.id })
    try {
      const result = await window.electronAPI.dispatchRequirement(payload)
      if (result.requirement) {
        const requirement = result.requirement
        set((state) => ({
          requirementSummariesByProjectId: {
            ...state.requirementSummariesByProjectId,
            [payload.projectId]: upsertSummary(state.requirementSummariesByProjectId[payload.projectId] ?? [], requirement),
          },
          requirementDetails: { ...state.requirementDetails, [detailKey(payload.projectId, requirement.id)]: requirement },
        }))
      }
      set({ requirementBusyId: null })
      return result
    } catch (error) {
      set({ requirementError: errorMessage(error), requirementBusyId: null })
      return null
    }
  },

  /** 文件变化（外部编辑器 / agent 直接改需求）后重新拉列表，丢弃详情缓存。 */
  applyRequirementFilesChanged: (projectId) => {
    set((state) => {
      const details = Object.fromEntries(Object.entries(state.requirementDetails).filter(([key]) => !key.startsWith(`${projectId}:`)))
      return { requirementDetails: details }
    })
    return get().loadProjectRequirements(projectId)
  },

  /** 派发弹窗里「设为默认」：写进全局 config，下次打开弹窗直接命中常用 Agent。 */
  setRequirementDispatchDefaultAgent: async (agent) => {
    const trimmed = agent.trim()
    if (!trimmed) return
    await persistRequirementDispatch(set, get, { defaultAgent: trimmed })
  },

  /** 中栏输入框的生成通道偏好，和默认 Agent 一样属于长期设置。 */
  setRequirementComposerSource: async (source) => {
    await persistRequirementDispatch(set, get, { composerSource: source })
  },

  /** 生成元信息不写 requirementError：失败要进弹窗，让用户选重试还是手填。 */
  generateRequirementMeta: async (request) => {
    try {
      return await window.electronAPI.generateRequirementMeta(request)
    } catch (error) {
      return { ok: false, meta: null, error: errorMessage(error), fallback: null, raw: null, source: request.source, durationMs: 0 }
    }
  },
})
