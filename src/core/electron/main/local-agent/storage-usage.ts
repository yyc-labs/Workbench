import { type Dirent, promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentStorageUsage, LocalAgentStorageUsageCategory, LocalAgentStorageUsageCategoryKey } from '../../../shared/localAgent/types'

/**
 * 会话目录占用统计：设置页要能回答「到底谁在占盘」。
 *
 * 只做只读扫描（stat 目录树），不跟随符号链接、不碰项目路径；分类口径与落盘布局一一对应，
 * 旧位置清除留下的整份备份（`<home>/.yworkbench/local-agent-backups`）单独统计，
 * 它在会话目录之外，属于可自行删除的一次性副本。
 */

const MIGRATION_BACKUP_DIR_NAME = 'local-agent-backups'

const CATEGORY_ORDER: LocalAgentStorageUsageCategoryKey[] = ['contexts', 'backups', 'logs', 'attachments', 'subagents', 'threads']

/** 相对 dataRoot 的路径归类：threads/<project>/<thread>/<folder>/...，其余 .jsonl 算日志。 */
function classify(relativePath: string): LocalAgentStorageUsageCategoryKey {
  const parts = relativePath.split('/')
  if (parts.length >= 5 && parts[0] === 'threads') {
    const folder = parts[3]
    if (folder === 'contexts') return 'contexts'
    if (folder === 'backups') return 'backups'
    if (folder === 'attachments') return 'attachments'
    if (folder === 'subagents') return 'subagents'
  }
  return parts[parts.length - 1]?.endsWith('.jsonl') ? 'logs' : 'threads'
}

interface TreeTotal {
  bytes: number
  fileCount: number
  byCategory: Map<LocalAgentStorageUsageCategoryKey, { bytes: number; fileCount: number }>
}

/** 递归累加目录树；读不到的子目录跳过，不因为一个坏目录让设置页整页失败。 */
async function walkTree(root: string, relative = '', total?: TreeTotal): Promise<TreeTotal> {
  const acc: TreeTotal = total ?? { bytes: 0, fileCount: 0, byCategory: new Map() }
  const dir = relative ? path.join(root, relative) : root
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[])
  for (const entry of entries) {
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await walkTree(root, next, acc)
      continue
    }
    if (!entry.isFile()) continue
    const stat = await fs.stat(path.join(root, next)).catch(() => null)
    if (!stat) continue
    acc.bytes += stat.size
    acc.fileCount += 1
    const key = classify(next)
    const bucket = acc.byCategory.get(key) ?? { bytes: 0, fileCount: 0 }
    bucket.bytes += stat.size
    bucket.fileCount += 1
    acc.byCategory.set(key, bucket)
  }
  return acc
}

export async function measureLocalAgentStorage(dataRoot: string): Promise<LocalAgentStorageUsage> {
  const tree = await walkTree(dataRoot)
  const categories: LocalAgentStorageUsageCategory[] = CATEGORY_ORDER.map((key) => {
    const bucket = tree.byCategory.get(key)
    return { key, bytes: bucket?.bytes ?? 0, fileCount: bucket?.fileCount ?? 0 }
  })
  const migrationBackupPath = path.join(path.dirname(dataRoot), MIGRATION_BACKUP_DIR_NAME)
  const migration = await walkTree(migrationBackupPath)
  return {
    dataRoot,
    totalBytes: tree.bytes,
    fileCount: tree.fileCount,
    categories,
    migrationBackupPath,
    migrationBackupBytes: migration.bytes,
    migrationBackupFiles: migration.fileCount,
  }
}
