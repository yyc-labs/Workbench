import { ipcRenderer } from 'electron'
import type { RequirementCreatePayload, RequirementDispatchPayload, RequirementGenerateMetaRequest, RequirementScheduleMode, RequirementStatus, RequirementUpdatePayload } from '../../shared/types/requirement'
import { IPC } from '../main/ipc'

export function createRequirementInvokeApi() {
  return {
    listProjectRequirements: (projectId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_LIST, projectId),
    listAllRequirements: () => ipcRenderer.invoke(IPC.REQUIREMENT_LIST_ALL),
    getRequirement: (projectId: string, requirementId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_GET, projectId, requirementId),
    createRequirement: (payload: RequirementCreatePayload) => ipcRenderer.invoke(IPC.REQUIREMENT_CREATE, payload),
    updateRequirement: (payload: RequirementUpdatePayload) => ipcRenderer.invoke(IPC.REQUIREMENT_UPDATE, payload),
    deleteRequirement: (projectId: string, requirementId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_DELETE, projectId, requirementId),
    setRequirementStatus: (args: { projectId: string; id: string; status: RequirementStatus }) => ipcRenderer.invoke(IPC.REQUIREMENT_SET_STATUS, args),
    scheduleRequirement: (args: { projectId: string; id: string; mode: RequirementScheduleMode }) => ipcRenderer.invoke(IPC.REQUIREMENT_SCHEDULE, args),
    previewRequirementPrompt: (projectId: string, requirementId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_PREVIEW_PROMPT, projectId, requirementId),
    dispatchRequirement: (payload: RequirementDispatchPayload) => ipcRenderer.invoke(IPC.REQUIREMENT_DISPATCH, payload),
    detectRequirementProviders: (projectId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_PROVIDERS_DETECT, projectId),
    getRequirementsDirPath: (projectId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_DIR_PATH, projectId),
    generateRequirementMeta: (request: RequirementGenerateMetaRequest) => ipcRenderer.invoke(IPC.REQUIREMENT_GENERATE_META, request),
    cancelRequirementGenerate: (requestId: string) => ipcRenderer.invoke(IPC.REQUIREMENT_GENERATE_CANCEL, requestId),
  }
}
