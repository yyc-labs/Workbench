import { ipcRenderer } from 'electron'
import type { SystemToolId, SystemToolTestResult, SystemToolsDetection } from '../../shared/systemTools'
import type { AiRuntimeProfile, ManagedProcessSnapshot, TerminalInventorySnapshot } from '../../shared/types'
import { IPC } from '../main/ipc'

export function createRuntimeInvokeApi() {
  return {
    getCapability: () => ipcRenderer.invoke(IPC.WSL_GET_CAPABILITY),

    listTmuxSessions: () => ipcRenderer.invoke(IPC.TMUX_LIST_SESSIONS),

    killTmuxSession: (sessionName: string) => ipcRenderer.invoke(IPC.TMUX_KILL_SESSION, sessionName),

    listTerminalProcesses: () => ipcRenderer.invoke(IPC.TERMINAL_LIST_ALL),

    listManagedProcesses: () => ipcRenderer.invoke(IPC.TERMINAL_LIST_MANAGED) as Promise<ManagedProcessSnapshot[]>,

    getTerminalInventorySnapshot: () => ipcRenderer.invoke(IPC.TERMINAL_INVENTORY_SNAPSHOT) as Promise<TerminalInventorySnapshot>,

    stopAllTerminalProcesses: () => ipcRenderer.invoke(IPC.TERMINAL_STOP_ALL),

    listAgentShellSlots: () => ipcRenderer.invoke(IPC.SHELL_POOL_LIST),

    stopAgentShellSlot: (slotKey: string) => ipcRenderer.invoke(IPC.SHELL_POOL_STOP_SLOT, slotKey),

    startRuntime: (projectId: string, projectPath: string, profile?: AiRuntimeProfile | null, cli?: 'claude' | 'codex' | 'codebuddy', resumeSessionId?: string) => ipcRenderer.invoke(IPC.RUNTIME_START, projectId, projectPath, profile, cli, resumeSessionId),

    getRuntimeDiagnostics: (profile?: AiRuntimeProfile | null) => ipcRenderer.invoke(IPC.RUNTIME_DIAGNOSTICS, profile),

    listRuntimeSessions: () => ipcRenderer.invoke(IPC.RUNTIME_LIST_SESSIONS),

    listRuntimeEntries: () => ipcRenderer.invoke(IPC.RUNTIME_LIST_ENTRIES),

    openTerminal: (sessionName: string, statusHint?: string) => ipcRenderer.invoke(IPC.SHELL_OPEN_TERMINAL, sessionName, statusHint),

    openPathTerminal: (folderPath: string, command?: string) => ipcRenderer.invoke(IPC.SHELL_OPEN_PATH_TERMINAL, folderPath, command),

    getInteractiveShellCommand: (useWsl: boolean) => ipcRenderer.invoke(IPC.SHELL_INTERACTIVE_SHELL, useWsl) as Promise<{ command: string; shellKind: string }>,

    detectSystemTools: (options?: { refresh?: boolean }) => ipcRenderer.invoke(IPC.SYSTEM_TOOLS_DETECT, options) as Promise<SystemToolsDetection>,

    testSystemTool: (id: SystemToolId) => ipcRenderer.invoke(IPC.SYSTEM_TOOLS_TEST, id) as Promise<SystemToolTestResult>,

    openSshTerminal: (payload: { host: string; port?: number; username: string; password?: string | null; route?: 'wsl' | 'windows' }) =>
      ipcRenderer.invoke(IPC.SHELL_OPEN_SSH_TERMINAL, payload) as Promise<{
        ok: boolean
        mode: 'wsl-expect' | 'native-ssh'
        autoLogin: boolean
        message?: string
        reason?: 'invalid-input' | 'windows-host-required' | 'wsl-not-installed' | 'wsl-distro-unavailable' | 'wsl-bash-unavailable' | 'wsl-expect-unavailable' | 'terminal-launch-failed'
      }>,
  }
}
