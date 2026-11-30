import { ipcRenderer } from 'electron'
import type { AgentCapabilityActionRequest, AgentCapabilityActionResult, AgentCapabilityCliPackageInfo, AgentCapabilityEnvOption, AgentCapabilityMatrixRequest, AgentCapabilityMatrixResult, AgentCapabilitySkillDocRequest, AgentCapabilitySkillDocResult } from '../../shared/agentCapability/types'
import { IPC } from '../main/ipc'

export function createAgentCapabilityInvokeApi() {
  return {
    agentCapability: {
      listEnvs: () => ipcRenderer.invoke(IPC.AGENT_CAPABILITY_LIST_ENVS) as Promise<AgentCapabilityEnvOption[]>,
      getMatrix: (request: AgentCapabilityMatrixRequest) => ipcRenderer.invoke(IPC.AGENT_CAPABILITY_GET_MATRIX, request) as Promise<AgentCapabilityMatrixResult>,
      installSkill: (request: AgentCapabilityActionRequest) => ipcRenderer.invoke(IPC.AGENT_CAPABILITY_INSTALL_SKILL, request) as Promise<AgentCapabilityActionResult>,
      readSkillDoc: (request: AgentCapabilitySkillDocRequest) => ipcRenderer.invoke(IPC.AGENT_CAPABILITY_SKILL_DOC, request) as Promise<AgentCapabilitySkillDocResult>,
      getCliPackage: () => ipcRenderer.invoke(IPC.AGENT_CAPABILITY_CLI_PACKAGE) as Promise<AgentCapabilityCliPackageInfo>,
    },
  }
}
