import { createHash } from 'node:crypto'

/** 远程文件浏览的指纹规则（纯函数，便于单测；不依赖 Electron 与 fs）。 */

export interface RemoteDirectoryEntry {
  name: string
  relativePath: string
  kind: 'file' | 'directory'
  /** 命中项目排除规则：仅占位展示，不可展开。 */
  isExcluded?: boolean
}

/** 文件指纹：只 stat，不读盘；秒级 mtime + size 足以判定“内容变了”。 */
export function remoteFileRev(mtimeMs: number, size: number): string {
  return `${Math.floor(mtimeMs)}:${size}`
}

/**
 * 目录指纹：对「已列出的直接子项」做稳定哈希（名称 + 类型 + 排除标记）。
 *
 * 不递归、不含子文件内容：目录 rev 的用途是「这份列表是否等价」，
 * 深层变化由它自己那一层的脏事件表达。秒级 mtime 的精度问题也由此规避。
 */
export function remoteDirectoryRev(entries: readonly RemoteDirectoryEntry[]): string {
  const hash = createHash('sha1')
  for (const entry of [...entries].sort((a, b) => a.relativePath.localeCompare(b.relativePath))) {
    hash.update(entry.relativePath)
    hash.update('\0')
    hash.update(entry.kind)
    hash.update('\0')
    hash.update(entry.isExcluded ? 'x' : '')
    hash.update('\n')
  }
  return hash.digest('hex').slice(0, 16)
}
