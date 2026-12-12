export type ExternalFileSource = 'open-with' | 'picked'

/** 系统「打开方式」/ 本机选择留下的外部文件记录：只存元数据，正文由原生缓存文件提供。 */
export type ExternalFileEntry = {
  id: string
  name: string
  mimeType: string
  size: number
  /** 应用缓存里的绝对路径；失败条目为空串。 */
  path: string
  openedAt: number
  source: ExternalFileSource
  /** `size-limit` / `copy-failed` 等：列表只展示，不进入预览。 */
  error?: string
}

const STORAGE_KEY = 'workbenchRemote.external-files'
const LIMIT = 20

function parseList(raw: unknown): ExternalFileEntry[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({
        id: String(item.id ?? ''),
        name: String(item.name ?? ''),
        mimeType: String(item.mimeType ?? 'application/octet-stream'),
        size: Number(item.size ?? 0),
        path: String(item.path ?? ''),
        openedAt: Number(item.openedAt ?? 0),
        source: item.source === 'picked' ? ('picked' as const) : ('open-with' as const),
        ...(typeof item.error === 'string' && item.error ? { error: item.error } : {}),
      }))
      .filter((item) => item.id !== '' && item.name !== '')
      .slice(0, LIMIT)
  } catch {
    return []
  }
}

export function loadExternalFiles(): ExternalFileEntry[] {
  try {
    return parseList(localStorage.getItem(STORAGE_KEY))
  } catch {
    return []
  }
}

function writeList(list: ExternalFileEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, LIMIT)))
  } catch {
    // 存储不可用时只影响下次启动的历史列表。
  }
}

/** 写入并置顶；同名同大小的旧记录被替换，避免反复打开同一文件堆满列表。 */
export function recordExternalFile(entry: ExternalFileEntry): ExternalFileEntry[] {
  const list = loadExternalFiles().filter((item) => !(item.name === entry.name && item.size === entry.size))
  const next = [{ ...entry, openedAt: entry.openedAt || Date.now() }, ...list].slice(0, LIMIT)
  writeList(next)
  return next
}

export function removeExternalFile(id: string): ExternalFileEntry[] {
  const next = loadExternalFiles().filter((item) => item.id !== id)
  writeList(next)
  return next
}

export function clearExternalFiles(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 同上。
  }
}
