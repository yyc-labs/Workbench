import { app } from 'electron'
import { mkdirSync } from 'fs'
import path from 'path'
import { objectRelativePath } from '../../../shared/codeSnapshot/objectKey'

const SNAPSHOTS_DIR_NAME = 'code-snapshots'
const OBJECTS_DIR_NAME = 'objects'
const SNAPSHOT_DB_FILE_NAME = 'snapshots.db'
const TMP_DIR_NAME = 'tmp'
const EXPORTS_DIR_NAME = 'exports'

/** 与 transcriptRepository 同一姿态：路径段必须无分隔符，防 projectId 越界写盘。 */
function assertSafePathSegment(value: string, label: string): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized || normalized.includes('/') || normalized.includes('\\') || normalized.includes('\0')) {
    throw new Error(`Invalid ${label}.`)
  }
  return normalized
}

export function snapshotsRootPath(): string {
  return path.join(app.getPath('userData'), SNAPSHOTS_DIR_NAME)
}

export function snapshotDbPath(): string {
  return path.join(snapshotsRootPath(), SNAPSHOT_DB_FILE_NAME)
}

export function projectObjectsDirPath(projectId: string): string {
  return path.join(snapshotsRootPath(), OBJECTS_DIR_NAME, assertSafePathSegment(projectId, 'project id'))
}

/** delta 两侧物化用的临时目录（与对象库同盘，保证 rename 原子性与跨边界一致性）。 */
export function projectTempDirPath(projectId: string): string {
  return path.join(snapshotsRootPath(), TMP_DIR_NAME, assertSafePathSegment(projectId, 'project id'))
}

export function objectFilePath(projectId: string, hash: string): string {
  return path.join(projectObjectsDirPath(projectId), objectRelativePath(hash))
}

/** 导出包默认落点（仍在 userData 里，由用户自行另存/分发）。 */
export function snapshotExportDirPath(): string {
  return path.join(snapshotsRootPath(), EXPORTS_DIR_NAME)
}

/**
 * 建目录失败只让快照降级（返回 false），绝不把异常抛回收取链路 ——
 * 与 ensureTranscriptDirWithReadme 的 best-effort 约定一致。
 */
export function ensureSnapshotsDir(dirPath: string): boolean {
  try {
    if (!dirPath) return false
    mkdirSync(dirPath, { recursive: true })
    return true
  } catch {
    return false
  }
}
