import { type Dirent, promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentStorageInfo, LocalAgentStorageRelocationResult } from '../../../shared/localAgent/types'

/**
 * 会话记录从 userData 搬到 home 的一次性搬迁。
 *
 * 三条硬规则：
 * 1. **只复制不删除**：旧目录原样保留，作为回滚托底；用户确认后才由人自己清理。
 * 2. **幂等可续跑**：目标已存在的文件直接跳过。旧位置不再写入，所以跳过不会丢新数据；
 *    目标位置的新会话是全新 threadId，也不会与旧文件撞名。
 * 3. **单文件失败不中断**：失败项逐条回报，全部成功才写迁移标记。
 */

const RELOCATION_MARKER_FILE = 'relocation.json'

interface RelocationMarker {
  relocatedAt: number
  from: string
  copied: number
  skipped: number
}

export interface LocalAgentStorageLocation {
  /** 新位置（home）。 */
  dataRoot: string
  /** 旧位置（userData）。 */
  legacyRoot: string
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}

/** 会话数 = `threads/<projectId>/<threadId>` 的目录数；读不到按 0 处理，不报错。 */
async function countThreads(dataRoot: string): Promise<number> {
  const projectsRoot = path.join(dataRoot, 'threads')
  let projects: string[]
  try {
    projects = (await fs.readdir(projectsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return 0
  }
  let total = 0
  for (const project of projects) {
    const threads = await fs.readdir(path.join(projectsRoot, project), { withFileTypes: true }).catch(() => [] as Dirent[])
    total += threads.filter((entry) => entry.isDirectory()).length
  }
  return total
}

async function readMarker(dataRoot: string): Promise<RelocationMarker | null> {
  try {
    const raw = await fs.readFile(path.join(dataRoot, RELOCATION_MARKER_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<RelocationMarker>
    if (typeof parsed.relocatedAt !== 'number') return null
    return { relocatedAt: parsed.relocatedAt, from: String(parsed.from ?? ''), copied: Number(parsed.copied ?? 0), skipped: Number(parsed.skipped ?? 0) }
  } catch {
    return null
  }
}

/** 设置页展示用：两个落点、各自会话数、上次迁移时间。 */
export async function readLocalAgentStorageInfo(location: LocalAgentStorageLocation): Promise<LocalAgentStorageInfo> {
  const marker = await readMarker(location.dataRoot)
  return {
    dataRoot: location.dataRoot,
    legacyRoot: location.legacyRoot,
    legacyExists: await pathExists(location.legacyRoot),
    threadCount: await countThreads(location.dataRoot),
    legacyThreadCount: await countThreads(location.legacyRoot),
    ...(marker ? { lastRelocatedAt: marker.relocatedAt } : {}),
  }
}

/** 递归收集文件（跳过目录本身），返回相对 root 的 POSIX 路径。 */
export async function collectFiles(root: string, relative = ''): Promise<string[]> {
  const dir = relative ? path.join(root, relative) : root
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[])
  const files: string[] = []
  for (const entry of entries) {
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(root, next)))
      continue
    }
    if (entry.isFile()) files.push(next)
  }
  return files
}

const COPY_TEMP_SUFFIX = '.relocating'

/**
 * 原子复制：先写同目录临时文件再 rename。
 * 直接写目标时，中途崩溃（退出、断电、盘满）会留下“存在但截断”的文件，
 * 而下一次运行又会因为它存在而跳过——坏内容就永久留下了。
 */
export async function copyFileAtomic(from: string, to: string): Promise<void> {
  await fs.mkdir(path.dirname(to), { recursive: true })
  const temp = `${to}${COPY_TEMP_SUFFIX}`
  try {
    await fs.copyFile(from, temp)
    await fs.rename(temp, to)
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function relocateLocalAgentStorage(location: LocalAgentStorageLocation): Promise<LocalAgentStorageRelocationResult> {
  const failed: Array<{ path: string; error: string }> = []
  let copied = 0
  let skipped = 0

  if (await pathExists(location.legacyRoot)) {
    for (const relative of await collectFiles(location.legacyRoot)) {
      const from = path.join(location.legacyRoot, relative)
      const to = path.join(location.dataRoot, relative)
      try {
        if (await pathExists(to)) {
          skipped += 1
          // 上次复制中途退出可能留下临时文件：目标已完整存在，顺手清掉，避免越积越多。
          await fs.rm(`${to}${COPY_TEMP_SUFFIX}`, { force: true }).catch(() => undefined)
          continue
        }
        await copyFileAtomic(from, to)
        copied += 1
      } catch (error) {
        failed.push({ path: relative, error: error instanceof Error ? error.message : String(error) })
      }
    }
  }

  // 标记只在完整成功时写：残留的失败项应当被再次执行覆盖，而不是被当成“已迁移”。
  if (failed.length === 0 && (copied > 0 || skipped > 0)) {
    const marker: RelocationMarker = { relocatedAt: Date.now(), from: location.legacyRoot, copied, skipped }
    await fs.mkdir(location.dataRoot, { recursive: true }).catch(() => undefined)
    await fs.writeFile(path.join(location.dataRoot, RELOCATION_MARKER_FILE), JSON.stringify(marker, null, 2), 'utf8').catch(() => undefined)
  }

  return { ok: failed.length === 0, copied, skipped, failed, info: await readLocalAgentStorageInfo(location) }
}
