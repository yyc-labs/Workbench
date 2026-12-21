import { type WorkingSetsState, createEmptyWorkingSetsState, normalizeWorkingSetsState } from './code.workingSets.model'

/**
 * 工作集的 renderer 侧持久化（localStorage，按项目）。
 * 与项目配置完全隔离，写入失败静默降级；写入由调用方防抖并在 pagehide 补写。
 */

const STORAGE_KEY_PREFIX = 'yyc-workbench.code-working-sets.'
export const CODE_WORKING_SETS_PERSIST_DEBOUNCE_MS = 220

export function codeWorkingSetsStorageKey(projectId: string): string {
  return `${STORAGE_KEY_PREFIX}${projectId}`
}

export function readWorkingSets(projectId: string): WorkingSetsState {
  try {
    const raw = localStorage.getItem(codeWorkingSetsStorageKey(projectId))
    if (!raw) return createEmptyWorkingSetsState()
    return normalizeWorkingSetsState(JSON.parse(raw) as unknown)
  } catch {
    return createEmptyWorkingSetsState()
  }
}

export function writeWorkingSets(projectId: string, state: WorkingSetsState): void {
  try {
    localStorage.setItem(codeWorkingSetsStorageKey(projectId), JSON.stringify(state))
  } catch {
    // 持久化是 best-effort：配额满或隐私模式失败时不影响工作集使用。
  }
}
