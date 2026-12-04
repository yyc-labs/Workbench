import { ipcRenderer } from 'electron'
import type { ApprovalDecision, ApprovalDemoRequestInput, ApprovalRequest, ApprovalRespondRequest } from '../../shared/approval/types'
import type { LocalAgentOpenThreadRequest } from '../../shared/localAgent/types'
import { IPC } from '../main/ipc'

export function createApprovalInvokeApi() {
  return {
    listApprovals: () => ipcRenderer.invoke(IPC.APPROVAL_LIST) as Promise<ApprovalRequest[]>,

    respondApproval: (request: ApprovalRespondRequest) => ipcRenderer.invoke(IPC.APPROVAL_RESPOND, request) as Promise<boolean>,

    requestDemoApproval: (input: ApprovalDemoRequestInput) => ipcRenderer.invoke(IPC.APPROVAL_REQUEST_DEMO, input) as Promise<ApprovalDecision>,

    openApprovalTarget: (target: LocalAgentOpenThreadRequest) => ipcRenderer.invoke(IPC.APPROVAL_OPEN_THREAD, target) as Promise<boolean>,
  }
}
