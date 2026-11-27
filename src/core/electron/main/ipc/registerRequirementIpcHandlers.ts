import { ipcMain } from 'electron'
import type { RequirementCreatePayload, RequirementDispatchPayload, RequirementGenerateMetaRequest, RequirementScheduleMode, RequirementStatus, RequirementUpdatePayload } from '../../../shared/types/requirement'
import { IPC } from '../ipc'
import { detectRequirementDispatchProviders } from '../requirement/requirementProviders'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

/** Attaches the file watcher the first time a project's pool is read. */
function watchProject(deps: RegisterIpcHandlersDependencies, projectId: string): void {
  const projectPath = deps.requirementService.projectPathFor(projectId)
  if (projectPath) deps.requirementFilesWatcher.ensureWatch(projectPath)
}

export function registerRequirementIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.REQUIREMENT_LIST, async (_event, projectId: string) => {
    watchProject(deps, projectId)
    return deps.requirementService.list(projectId)
  })

  ipcMain.handle(IPC.REQUIREMENT_LIST_ALL, async () => {
    return deps.requirementService.listAll()
  })

  ipcMain.handle(IPC.REQUIREMENT_GET, async (_event, projectId: string, requirementId: string) => {
    watchProject(deps, projectId)
    return deps.requirementService.get(projectId, requirementId)
  })

  ipcMain.handle(IPC.REQUIREMENT_CREATE, async (_event, payload: RequirementCreatePayload) => {
    watchProject(deps, payload.projectId)
    return deps.requirementService.create(payload)
  })

  ipcMain.handle(IPC.REQUIREMENT_UPDATE, async (_event, payload: RequirementUpdatePayload) => {
    return deps.requirementService.update(payload)
  })

  ipcMain.handle(IPC.REQUIREMENT_DELETE, async (_event, projectId: string, requirementId: string) => {
    return deps.requirementService.remove(projectId, requirementId)
  })

  ipcMain.handle(IPC.REQUIREMENT_SET_STATUS, async (_event, args: { projectId: string; id: string; status: RequirementStatus }) => {
    return deps.requirementService.setStatus(args)
  })

  ipcMain.handle(IPC.REQUIREMENT_SCHEDULE, async (_event, args: { projectId: string; id: string; mode: RequirementScheduleMode }) => {
    return deps.requirementService.schedule(args)
  })

  ipcMain.handle(IPC.REQUIREMENT_PREVIEW_PROMPT, async (_event, projectId: string, requirementId: string) => {
    return deps.requirementService.previewPrompt(projectId, requirementId)
  })

  ipcMain.handle(IPC.REQUIREMENT_DISPATCH, async (_event, payload: RequirementDispatchPayload) => {
    return deps.requirementService.dispatch(payload)
  })

  // 派发弹窗打开时探测：按项目落点环境（native / WSL）检查各 provider 二进制是否存在。
  ipcMain.handle(IPC.REQUIREMENT_PROVIDERS_DETECT, async (_event, projectId: string) => {
    const projectPath = deps.requirementService.projectPathFor(projectId)
    if (!projectPath) return []
    return await detectRequirementDispatchProviders(projectPath)
  })

  ipcMain.handle(IPC.REQUIREMENT_DIR_PATH, async (_event, projectId: string) => {
    return deps.requirementService.requirementsDirPath(projectId)
  })

  // 生成失败不 throw：结果对象里带 error 与兜底猜测，页面据此决定打开中栏选择区还是重试。
  ipcMain.handle(IPC.REQUIREMENT_GENERATE_META, async (_event, request: RequirementGenerateMetaRequest) => {
    return deps.requirementService.generateMeta(request)
  })

  // 取消发送：掐掉在途的模型请求或 agent 子进程，返回是否真有这么一个在途请求。
  ipcMain.handle(IPC.REQUIREMENT_GENERATE_CANCEL, async (_event, requestId: string) => {
    return deps.requirementService.cancelGenerateMeta(requestId)
  })
}
