import { ipcMain } from 'electron'
import type { ApprovalDemoRequestInput, ApprovalRequest, ApprovalRespondRequest } from '../../../shared/approval/types'
import type { LocalAgentOpenThreadRequest } from '../../../shared/localAgent/types'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerApprovalIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  const service = deps.approvalService
  ipcMain.handle(IPC.APPROVAL_LIST, () => service.list() satisfies ApprovalRequest[])
  ipcMain.handle(IPC.APPROVAL_RESPOND, (_event, request: ApprovalRespondRequest) => service.respond(request.id, request.approved, request.remember === true, request.answers, request.supplement))
  // 演示入口专用：走同一条广播/通知/回收链路，但只是内存级请求，不触发任何执行。
  ipcMain.handle(IPC.APPROVAL_REQUEST_DEMO, (_event, input: ApprovalDemoRequestInput) => service.request({ source: 'local-agent', kind: 'command', command: input.command, cwd: input.cwd, timeoutSec: input.timeoutSec, context: input.context }))
  // toast「去处理」：主进程决定送到已打开的独立 Agents 窗口，还是导航主窗口的项目 Agent 页。
  ipcMain.handle(IPC.APPROVAL_OPEN_THREAD, (_event, target: LocalAgentOpenThreadRequest) => {
    deps.openApprovalTarget(target ?? {})
    return true
  })
}
