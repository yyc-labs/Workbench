/**
 * Host 写入备份恢复（G7）：恢复与写入走同一套 containment / 排除规则 / 审批。
 * 备份元数据可能被外部篡改，因此只信任 HostBackupStore.get 校验过的记录。
 */
import type { AgentHostBackupRestoreResult } from '../../../../shared/agentRuntime/runtimeApi'
import { resolveContainedPath } from '../host/path-security'
import type { HostBackupStore } from './host-backup-store'

export interface HostBackupRestoreDeps {
  roots: (sessionId?: string) => readonly string[]
  realpath: (path: string) => Promise<string>
  /** 项目外恢复审批：与 Host 写入同一通道。 */
  approve?: (input: { operation: 'write'; path: string; sessionId?: string }) => Promise<boolean>
  isWriteExcluded?: (absolutePath: string) => boolean
  copyFile: (from: string, to: string) => Promise<void>
}

export async function restoreHostBackup(store: HostBackupStore, id: string, deps: HostBackupRestoreDeps): Promise<AgentHostBackupRestoreResult> {
  const found = await store.get(id)
  if (!found) return { ok: false, error: 'not-found' }
  const originalPath = found.record.originalPath
  const sessionId = found.record.sessionRef?.sessionId
  const resolution = await resolveContainedPath({ candidate: originalPath, roots: deps.roots(sessionId), realpath: deps.realpath })
  if (resolution.reason === 'invalid') return { ok: false, error: 'invalid-path' }

  let target: string
  if (resolution.ok && resolution.path) {
    target = resolution.path
  } else {
    const sessionId = found.record.sessionRef?.sessionId
    const approved = (await deps.approve?.({ operation: 'write', path: originalPath, ...(sessionId ? { sessionId } : {}) })) ?? false
    if (!approved) return { ok: false, error: 'denied' }
    target = await deps.realpath(originalPath).catch(() => originalPath)
  }
  if (deps.isWriteExcluded?.(target)) return { ok: false, error: 'excluded' }
  try {
    await deps.copyFile(found.record.backupPath, target)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'io' }
  }
  return { ok: true, restoredPath: target }
}
