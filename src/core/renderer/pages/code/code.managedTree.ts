import type { ProjectFileNode } from '../../../shared/types'

function cloneNode(node: ProjectFileNode): ProjectFileNode {
  return { ...node, children: node.children?.map(cloneNode) }
}

/**
 * 完整项目树快照 → 弹窗用树：直接深拷贝，不做任何路径归一化/裁剪。
 * 数据全量等于传入的 tree.nodes，不受工作集范围或其它过滤规则影响。
 * extraPaths（knownFilePaths）只补入尚未出现在树里的已打开文件。
 */
export function buildManagedTree(nodes: readonly ProjectFileNode[], extraPaths?: readonly string[] | ReadonlySet<string>): ProjectFileNode[] {
  const root = nodes.map(cloneNode)
  const seen = new Set<string>()
  const collect = (items: readonly ProjectFileNode[]) => {
    for (const node of items) {
      seen.add(node.relativePath)
      if (node.children) collect(node.children)
    }
  }
  collect(root)

  if (extraPaths) {
    const list = extraPaths instanceof Set ? Array.from(extraPaths) : extraPaths
    for (const raw of list) {
      if (typeof raw !== 'string' || !raw || seen.has(raw)) continue
      seen.add(raw)
      const parts = raw.split('/').filter(Boolean)
      if (parts.length === 0) continue
      let level = root
      for (let index = 0; index < parts.length - 1; index += 1) {
        const dirPath = parts.slice(0, index + 1).join('/')
        let dir = level.find((node) => node.kind === 'directory' && node.relativePath === dirPath)
        if (!dir) {
          dir = { name: parts[index], relativePath: dirPath, kind: 'directory', hasChildren: true, isLoaded: true, children: [] }
          level.push(dir)
        }
        level = dir.children ?? (dir.children = [])
      }
      const name = parts[parts.length - 1]
      if (!level.some((node) => node.relativePath === raw)) {
        level.push({ name, relativePath: raw, kind: 'file' })
      }
    }
  }
  return root
}

/** 按名称/路径过滤树：自身命中保留整棵子树，否则只保留含命中项的祖先链（仅搜索时使用，不改源数据）。 */
export function filterManagedTree(nodes: readonly ProjectFileNode[], query: string): ProjectFileNode[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...nodes]
  const visit = (node: ProjectFileNode): ProjectFileNode | null => {
    const selfMatch = node.relativePath.toLowerCase().includes(needle) || node.name.toLowerCase().includes(needle)
    if (selfMatch) return node
    const children = (node.children ?? []).map(visit).filter((child): child is ProjectFileNode => child !== null)
    if (children.length === 0) return null
    return { ...node, children }
  }
  return nodes.map(visit).filter((node): node is ProjectFileNode => node !== null)
}
