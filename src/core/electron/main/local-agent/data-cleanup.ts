import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentStorageCleanupResult } from '../../../shared/localAgent/types'
import { collectFiles, copyFileAtomic, type LocalAgentStorageLocation, readLocalAgentStorageInfo } from './data-relocation'

/**
 * 清除旧位置（userData 下的会话目录），**但先把整份数据备份到 home 里**。
 *
 * 安全顺序不可颠倒：备份 → 校验文件数 → 删除。任何一步失败都保留旧目录，
 * 宁可留着重复数据，也不要在没有副本的情况下删掉会话历史。
 *
 * 备份放在 `<home>/.yworkbench/local-agent-backups/<时间戳>/`：与数据同处 home，
 * 不随应用卸载消失，用户可自行打开或删除。
 */

export const BACKUP_DIR_NAME = 'local-agent-backups'
const CLEANUP_MARKER_FILE = 'cleanup.json'

export interface LocalAgentCleanupState {
  at: number
  backupPath: string
  files: number
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}

function timestampLabel(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** 同一秒内重复清除时不要彼此覆盖：依次尝试 `<时间戳>`、`<时间戳>-1`… */
async function allocateBackupDir(parentDir: string): Promise<string> {
  const base = path.join(parentDir, BACKUP_DIR_NAME)
  const label = timestampLabel(new Date())
  for (let index = 0; index < 100; index += 1) {
    const candidate = path.join(base, index === 0 ? label : `${label}-${index}`)
    if (!(await pathExists(candidate))) return candidate
  }
  throw new Error(`Could not allocate a backup directory under ${base}`)
}

/** 读取上次清除的备份位置；设置页据此显示“备份在哪”。 */
export async function readLocalAgentCleanupState(dataRoot: string): Promise<LocalAgentCleanupState | null> {
  try {
    const raw = await fs.readFile(path.join(dataRoot, CLEANUP_MARKER_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<LocalAgentCleanupState>
    if (typeof parsed.at !== 'number' || typeof parsed.backupPath !== 'string') return null
    return { at: parsed.at, backupPath: parsed.backupPath, files: Number(parsed.files ?? 0) }
  } catch {
    return null
  }
}

export async function backupAndClearLegacyStorage(location: LocalAgentStorageLocation): Promise<LocalAgentStorageCleanupResult> {
  const info = await readLocalAgentStorageInfo(location)
  if (!info.legacyExists) {
    return { ok: true, backupPath: null, backedUpFiles: 0, cleared: false, failed: [], info }
  }

  const files = await collectFiles(location.legacyRoot)
  const backupPath = await allocateBackupDir(path.dirname(location.dataRoot))
  const failed: Array<{ path: string; error: string }> = []
  for (const relative of files) {
    try {
      await copyFileAtomic(path.join(location.legacyRoot, relative), path.join(backupPath, relative))
    } catch (error) {
      failed.push({ path: relative, error: error instanceof Error ? error.message : String(error) })
    }
  }

  if (failed.length > 0) {
    return {
      ok: false,
      backupPath,
      backedUpFiles: files.length - failed.length,
      cleared: false,
      failed,
      error: 'Backup is incomplete, so the old folder was kept.',
      info: await readLocalAgentStorageInfo(location),
    }
  }

  // 校验：备份里的文件数必须与来源一致，否则不删。
  const backedUpFiles = (await collectFiles(backupPath)).length
  if (backedUpFiles !== files.length) {
    return {
      ok: false,
      backupPath,
      backedUpFiles,
      cleared: false,
      failed,
      error: `Backup holds ${backedUpFiles} of ${files.length} files, so the old folder was kept.`,
      info: await readLocalAgentStorageInfo(location),
    }
  }

  try {
    await fs.rm(location.legacyRoot, { recursive: true, force: true })
  } catch (error) {
    return {
      ok: false,
      backupPath,
      backedUpFiles,
      cleared: false,
      failed,
      error: `Backup is complete but the old folder could not be removed: ${error instanceof Error ? error.message : String(error)}`,
      info: await readLocalAgentStorageInfo(location),
    }
  }

  const state: LocalAgentCleanupState = { at: Date.now(), backupPath, files: backedUpFiles }
  await fs.mkdir(location.dataRoot, { recursive: true }).catch(() => undefined)
  await fs.writeFile(path.join(location.dataRoot, CLEANUP_MARKER_FILE), JSON.stringify(state, null, 2), 'utf8').catch(() => undefined)

  return { ok: true, backupPath, backedUpFiles, cleared: true, failed, info: await readLocalAgentStorageInfo(location) }
}
