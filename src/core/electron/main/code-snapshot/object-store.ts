import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { objectRelativePath } from '../../../shared/codeSnapshot/objectKey'
import { ensureSnapshotsDir, projectObjectsDirPath } from './paths'

const HASH_PATTERN = /^[0-9a-f]{64}$/
const OBJECTS_SHARD_ROOT = 'sha256'

export function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

export function isContentHash(value: string): boolean {
  return HASH_PATTERN.test(value.trim().toLowerCase())
}

export type WriteObjectResult = {
  hash: string
  bytes: number
  /** 已存在同内容对象（CAS 去重命中），未重复落盘。 */
  deduped: boolean
}

export type ObjectStore = {
  hasObject: (projectId: string, hash: string) => Promise<boolean>
  /** 读对象并复核内容 hash（防半截写盘）；不匹配返回 null 由上层回退。 */
  readObject: (projectId: string, hash: string) => Promise<Buffer | null>
  writeObject: (projectId: string, content: Buffer | string) => Promise<WriteObjectResult | null>
  listObjectHashes: (projectId: string) => Promise<Array<{ hash: string; bytes: number }>>
  deleteObjects: (projectId: string, hashes: readonly string[]) => Promise<{ removed: number; freedBytes: number }>
}

function shardDirPath(projectId: string, hash: string): string {
  return path.dirname(path.join(projectObjectsDirPath(projectId), objectRelativePath(hash)))
}

function objectPathIn(projectId: string, hash: string): string {
  return path.join(shardDirPath(projectId, hash), hash)
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath)
    return stat.isFile()
  } catch {
    return false
  }
}

/** 递归列出 sha256/<分片>/<对象>，只认 64 位十六进制文件名。 */
async function walkShards(root: string, prefix: string, sink: Array<{ hash: string; bytes: number }>): Promise<void> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await walkShards(path.join(root, entry.name), `${prefix}${entry.name}/`, sink)
      continue
    }
    if (!entry.isFile() || !HASH_PATTERN.test(entry.name)) continue
    let bytes = 0
    try {
      bytes = (await fs.stat(path.join(root, entry.name))).size
    } catch {
      continue
    }
    sink.push({ hash: entry.name, bytes })
  }
}

export function createObjectStore(): ObjectStore {
  return {
    hasObject: async (projectId, hash) => {
      const normalized = hash.trim().toLowerCase()
      if (!isContentHash(normalized)) return false
      return isFile(objectPathIn(projectId, normalized))
    },

    readObject: async (projectId, hash) => {
      const normalized = hash.trim().toLowerCase()
      if (!isContentHash(normalized)) return null
      try {
        const buffer = await fs.readFile(objectPathIn(projectId, normalized))
        return sha256Hex(buffer) === normalized ? buffer : null
      } catch {
        return null
      }
    },

    writeObject: async (projectId, content) => {
      const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8')
      const hash = sha256Hex(buffer)
      const dirPath = shardDirPath(projectId, hash)
      if (!ensureSnapshotsDir(dirPath)) return null
      const target = path.join(dirPath, hash)
      if (await isFile(target)) return { hash, bytes: buffer.length, deduped: true }

      // 同目录 tmp + rename：要么完整可见，要么完全不存在，避免半截对象进库。
      const tempPath = path.join(dirPath, `.${hash}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`)
      try {
        await fs.writeFile(tempPath, buffer)
        try {
          await fs.rename(tempPath, target)
        } catch (error) {
          // 并发写同一内容时 rename 可能撞上已存在的目标，视作去重命中。
          if ((error as NodeJS.ErrnoException)?.code === 'EEXIST' && (await isFile(target))) {
            await fs.unlink(tempPath).catch(() => {})
            return { hash, bytes: buffer.length, deduped: true }
          }
          throw error
        }
        return { hash, bytes: buffer.length, deduped: false }
      } catch {
        await fs.unlink(tempPath).catch(() => {})
        return null
      }
    },

    listObjectHashes: async (projectId) => {
      const sink: Array<{ hash: string; bytes: number }> = []
      await walkShards(path.join(projectObjectsDirPath(projectId), OBJECTS_SHARD_ROOT), '', sink)
      return sink
    },

    deleteObjects: async (projectId, hashes) => {
      let removed = 0
      let freedBytes = 0
      for (const rawHash of hashes) {
        const normalized = rawHash.trim().toLowerCase()
        if (!isContentHash(normalized)) continue
        const target = objectPathIn(projectId, normalized)
        try {
          freedBytes += (await fs.stat(target)).size
          await fs.unlink(target)
          removed += 1
        } catch {
          continue
        }
      }
      return { removed, freedBytes }
    },
  }
}
