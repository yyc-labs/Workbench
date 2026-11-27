/**
 * 文件树 → 其他落点的拖拽载荷：只传「项目相对路径」，不传 File 对象，
 * 因此不会撞上 document 级的 GlobalProjectDropListener（它只认 dataTransfer.files 的项目导入）。
 * 目录路径带尾斜杠（`src/`），落点据此区分文件夹引用与文件引用；按路径使用时记得去掉。
 */
export const PROJECT_PATH_DRAG_MIME = 'application/x-yworkbench-project-paths'

/** 单次拖拽最多带多少条路径，避免巨型选区把 dataTransfer 撑爆。 */
const MAX_DRAG_PATHS = 200

type DataTransferLike = {
  effectAllowed?: string
  setData: (format: string, value: string) => void
  getData: (format: string) => string
}

function normalizePathList(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of paths) {
    const normalized = raw
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/{2,}$/, '/')
    if (!normalized || normalized === '.' || normalized === '/') continue
    if (seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
    if (result.length >= MAX_DRAG_PATHS) break
  }
  return result
}

export function writeProjectPathsToDataTransfer(dataTransfer: DataTransferLike, paths: readonly string[]): number {
  const normalized = normalizePathList(paths)
  if (normalized.length === 0) return 0
  dataTransfer.effectAllowed = 'copy'
  dataTransfer.setData(PROJECT_PATH_DRAG_MIME, JSON.stringify(normalized))
  // text/plain 兜底：拖到系统应用或本仓库外的落点时仍是可读的路径列表。
  dataTransfer.setData('text/plain', normalized.join('\n'))
  return normalized.length
}

/** 读取拖拽载荷；非本应用拖出的数据返回空数组，由调用方决定回落行为。 */
export function readProjectPathsFromDataTransfer(dataTransfer: DataTransferLike | null | undefined): string[] {
  if (!dataTransfer) return []

  const encoded = dataTransfer.getData(PROJECT_PATH_DRAG_MIME)
  if (encoded) {
    try {
      const parsed: unknown = JSON.parse(encoded)
      if (Array.isArray(parsed)) return normalizePathList(parsed.filter((item): item is string => typeof item === 'string'))
    } catch {
      // 载荷损坏时继续走 text/plain
    }
  }

  const text = dataTransfer.getData('text/plain')
  if (!text) return []
  return normalizePathList(text.split(/\r?\n/))
}
