import { ipcMain } from 'electron'
import type { AgentCapabilityActionRequest, AgentCapabilityMatrixRequest, AgentCapabilitySkillDocRequest } from '../../../shared/agentCapability/types'
import { agentCapabilityService } from '../agent-capability/agentCapabilityService'
import { IPC } from '../ipc'

/** agent-capability（docs/todo/22 §11）：handler 只做通道转发，能力住在 service + application 用例。 */
export function registerAgentCapabilityIpcHandlers(): void {
  ipcMain.handle(IPC.AGENT_CAPABILITY_LIST_ENVS, () => agentCapabilityService.listEnvs())
  ipcMain.handle(IPC.AGENT_CAPABILITY_GET_MATRIX, (_event, request: AgentCapabilityMatrixRequest) => agentCapabilityService.getMatrix(request))
  ipcMain.handle(IPC.AGENT_CAPABILITY_INSTALL_SKILL, (_event, request: AgentCapabilityActionRequest) => agentCapabilityService.installSkill(request))
  ipcMain.handle(IPC.AGENT_CAPABILITY_SKILL_DOC, (_event, request: AgentCapabilitySkillDocRequest) => agentCapabilityService.readSkillDoc(request))
  ipcMain.handle(IPC.AGENT_CAPABILITY_CLI_PACKAGE, () => agentCapabilityService.getCliPackageInfo())
}
