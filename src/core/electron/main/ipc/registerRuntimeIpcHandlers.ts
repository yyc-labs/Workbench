import { ipcMain } from 'electron'
import { isSystemToolId } from '../../../shared/systemTools'
import type { AiRuntimeProfile, TerminalProcessInventory, TerminalStopAllResult } from '../../../shared/types'
import { IPC } from '../ipc'
import { openSshTerminal, openTerminalAtPath } from '../shell/openers'
import { resolveInteractiveShellCommand } from '../shell/windows-shell'
import { detectSystemTools } from '../system-tools/system-tool-resolver'
import { testSystemTool } from '../system-tools/system-tool-tester'
import { tmuxManager } from '../tmux-manager'
import { getBootDistro, type RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerRuntimeIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.RUNTIME_START, async (_event, projectId: string, projectPath: string, profile?: AiRuntimeProfile | null, cli?: 'claude' | 'codex' | 'codebuddy', resumeSessionId?: string) => {
    return deps.runtimeService.startRuntime(projectId, projectPath, profile, cli, resumeSessionId)
  })

  ipcMain.handle(IPC.SHELL_OPEN_TERMINAL, async (_event, sessionName: string, statusHint?: string) => {
    return deps.runtimeService.openRuntimeTerminal(sessionName, statusHint)
  })

  ipcMain.handle(IPC.SHELL_OPEN_PATH_TERMINAL, async (_event, folderPath: string, command?: string) => {
    return openTerminalAtPath(folderPath, getBootDistro(deps), command)
  })

  ipcMain.handle(IPC.SHELL_INTERACTIVE_SHELL, async (_event, useWsl: boolean) => {
    return resolveInteractiveShellCommand(useWsl === true)
  })

  ipcMain.handle(IPC.SYSTEM_TOOLS_DETECT, async (_event, options?: { refresh?: boolean }) => {
    return detectSystemTools(options)
  })

  // 自检会真跑一次 `--version`（或检查 GUI 工具的文件），因此不经缓存直出结果。
  ipcMain.handle(IPC.SYSTEM_TOOLS_TEST, async (_event, id: unknown) => {
    if (!isSystemToolId(id)) throw new Error('Unknown system tool id')
    return testSystemTool(id)
  })

  ipcMain.handle(
    IPC.SHELL_OPEN_SSH_TERMINAL,
    async (
      _event,
      payload: {
        host: string
        port?: number
        username: string
        password?: string | null
        route?: 'wsl' | 'windows'
      },
    ) => {
      return openSshTerminal(getBootDistro(deps), payload)
    },
  )

  ipcMain.handle(IPC.RUNTIME_LIST_ENTRIES, () => {
    return deps.runtimeService.listRuntimeEntries()
  })

  ipcMain.handle(IPC.RUNTIME_LIST_SESSIONS, () => {
    return deps.runtimeService.listRuntimeSessions()
  })

  ipcMain.handle(IPC.RUNTIME_DIAGNOSTICS, async (_event, profile?: AiRuntimeProfile | null) => {
    return deps.runtimeService.diagnoseRuntime(profile)
  })

  ipcMain.handle(IPC.WSL_GET_CAPABILITY, () => {
    return deps.getCapability()
  })

  ipcMain.handle(IPC.TMUX_LIST_SESSIONS, () => {
    return tmuxManager.listLauncherSessions()
  })

  ipcMain.handle(IPC.TMUX_KILL_SESSION, (_event, sessionName: string) => {
    return deps.runtimeService.killTmuxSession(sessionName)
  })

  ipcMain.handle(IPC.TERMINAL_LIST_ALL, async (): Promise<TerminalProcessInventory> => {
    return deps.runtimeService.listTerminalInventory()
  })

  // 轻量快照：只读 ProcessManager 内存 Map，不查 WSL/tmux 运行时会话（那可能耗时数百毫秒以上）。
  ipcMain.handle(IPC.TERMINAL_LIST_MANAGED, () => {
    return deps.getProcessManager()?.listManagedProcesses() ?? []
  })

  // 带版本号的清单快照：renderer 启动/重连时建立基线；与 terminal:inventory-changed
  // 增量事件共用 revision，旧快照不会覆盖较新的事件状态。
  ipcMain.handle(IPC.TERMINAL_INVENTORY_SNAPSHOT, () => {
    return deps.getProcessManager()?.getInventorySnapshot() ?? { revision: 0, managedProcesses: [] }
  })

  ipcMain.handle(IPC.TERMINAL_STOP_ALL, async (): Promise<TerminalStopAllResult> => {
    return deps.runtimeService.stopAllTerminals()
  })

  ipcMain.handle(IPC.SHELL_POOL_LIST, () => deps.shellPool.listSlots())

  ipcMain.handle(IPC.SHELL_POOL_STOP_SLOT, (_event, slotKey: string) => deps.shellPool.stopSlot(slotKey))
}
