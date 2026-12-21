import { type CodeWorkspaceRailState, createEmptyWorkspaceRailState, normalizeWorkspaceRailState } from './code.workspaceRailModel'

/**
 * 工作区 Rail 布局的 renderer 侧持久化（localStorage，按项目）。
 * 写入失败静默降级；写入由调用方防抖并在 pagehide 补写。
 */

const STORAGE_KEY_PREFIX = 'yyc-workbench.code-workspace-rail.'
export const CODE_WORKSPACE_RAIL_PERSIST_DEBOUNCE_MS = 220

export function codeWorkspaceRailStorageKey(projectId: string): string {
  return `${STORAGE_KEY_PREFIX}${projectId}`
}

export function readCodeWorkspaceRailState(projectId: string): CodeWorkspaceRailState {
  try {
    const raw = localStorage.getItem(codeWorkspaceRailStorageKey(projectId))
    if (!raw) return createEmptyWorkspaceRailState()
    return normalizeWorkspaceRailState(JSON.parse(raw) as unknown)
  } catch {
    return createEmptyWorkspaceRailState()
  }
}

export function writeCodeWorkspaceRailState(projectId: string, state: CodeWorkspaceRailState): void {
  try {
    localStorage.setItem(codeWorkspaceRailStorageKey(projectId), JSON.stringify(state))
  } catch {
    // 持久化是 best-effort：配额满或隐私模式失败时不影响工作区使用。
  }
}
