import type { DetailGitSnapshot } from './detail.types'

export type GitChangedFile = DetailGitSnapshot['changedFiles'][number]

export type ChangedFileTreeNode =
  | {
      kind: 'dir'
      name: string
      path: string
      fileCount: number
      children: ChangedFileTreeNode[]
    }
  | {
      kind: 'file'
      name: string
      file: GitChangedFile
    }

type DirAccumulator = {
  dirs: Map<string, DirAccumulator>
  files: GitChangedFile[]
}

function countFiles(nodes: ChangedFileTreeNode[]): number {
  let total = 0
  for (const node of nodes) total += node.kind === 'dir' ? node.fileCount : 1
  return total
}

function toNodes(accumulator: DirAccumulator, prefix: string): ChangedFileTreeNode[] {
  const dirs = [...accumulator.dirs.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, child]) => {
      const path = prefix ? `${prefix}/${name}` : name
      const children = toNodes(child, path)
      return { kind: 'dir' as const, name, path, fileCount: countFiles(children), children }
    })
  const files = [...accumulator.files]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map((file) => ({
      kind: 'file' as const,
      name: file.path.split('/').pop() || file.path,
      file,
    }))
  return [...dirs, ...files]
}

export function buildChangedFileTree(files: GitChangedFile[]): ChangedFileTreeNode[] {
  const root: DirAccumulator = { dirs: new Map(), files: [] }
  for (const file of files) {
    const segments = file.path.split('/').filter(Boolean)
    if (segments.length === 0) continue
    let cursor = root
    for (let index = 0; index < segments.length - 1; index += 1) {
      const name = segments[index]
      let next = cursor.dirs.get(name)
      if (!next) {
        next = { dirs: new Map(), files: [] }
        cursor.dirs.set(name, next)
      }
      cursor = next
    }
    cursor.files.push(file)
  }
  return toNodes(root, '')
}
