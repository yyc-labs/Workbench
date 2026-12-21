/**
 * 文件树 → 其他落点的拖拽载荷：只传「项目相对路径」，不传 File 对象，
 * 因此不会撞上 document 级的 GlobalProjectDropListener（它只认 dataTransfer.files 的项目导入）。
 * 目录路径带尾斜杠（`src/`），落点据此区分文件夹引用与文件引用；按路径使用时记得去掉。
 */
export const PROJECT_PATH_DRAG_MIME = 'application/x-yworkbench-project-paths'

/** 拖拽期间的宿主标记：dragover 阶段读不到自定义 MIME 时，落点仍能认出「这是文件树拖拽」。 */
const PROJECT_PATH_DRAG_ATTRIBUTE = 'data-project-path-drag'
let dragEndCleanupBound = false

/** 外部文件拖拽（系统文件拖进应用）：dataTransfer 含 Files 类型或文件项。 */
function isExternalFileDrag(event: DragEvent): boolean {
  const dataTransfer = event.dataTransfer
  if (!dataTransfer) return false
  const items = dataTransfer.items
  if (items && items.length > 0) {
    for (const item of items) {
      if (item.kind === 'file') return true
    }
  }
  const types = dataTransfer.types
  if (!types) return false
  if (typeof (types as unknown as string[]).includes === 'function') {
    return (types as unknown as string[]).includes('Files')
  }
  return (types as unknown as { contains?: (value: string) => boolean }).contains?.('Files') ?? false
}

/** 项目路径拖拽或外部文件拖拽：落到 Monaco 都要拦，避免把路径当文本插入正在编辑的文件。 */
function isDropGuardActive(event: DragEvent): boolean {
  return isProjectPathDragActive() || isExternalFileDrag(event)
}

/**
 * 捕获阶段拦掉落到 Monaco 的拖拽：Monaco 的 drop/dragover 绑在 domNode 上（冒泡阶段），
 * 这里在 window 捕获阶段先拦，路径就不会被当文本插入正在编辑的文件。
 * 注意：stopPropagation 不阻断 window 捕获阶段后续监听器——useCodeWorkspaceHtml5Drop 同样
 * 在捕获阶段处理（且在守卫之后注册），所以落下落点仍能在工作区面板里打开路径。
 */
function handleProjectPathDragOverCapture(event: DragEvent): void {
  if (!isDropGuardActive(event)) return
  const target = event.target
  if (target instanceof Element && target.closest('.monaco-editor')) {
    // 不调 preventDefault：让浏览器保持「禁止放置」光标；同时拦住 Monaco 自己的 dragover。
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
  }
}

/** 捕获阶段的 drop 守卫：拦截落到 Monaco 的路径，避免当文本插入；落点逻辑随后在面板里处理打开。 */
function handleProjectPathDropCapture(event: DragEvent): void {
  if (isDropGuardActive(event)) {
    const target = event.target
    if (target instanceof Element && target.closest('.monaco-editor')) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  // 拖拽在任何落点结束/取消都会清标记，避免残留影响后续普通文本拖拽。
  endProjectPathDrag()
}

/** 守卫监听在模块加载时无条件绑定：外部文件拖拽不会走 beginProjectPathDrag，不能等它来绑。 */
function bindDropGuardListeners(): void {
  if (dragEndCleanupBound || typeof window === 'undefined') return
  dragEndCleanupBound = true
  window.addEventListener('dragend', endProjectPathDrag, true)
  window.addEventListener('dragover', handleProjectPathDragOverCapture, true)
  window.addEventListener('drop', handleProjectPathDropCapture, true)
}
bindDropGuardListeners()

export function beginProjectPathDrag(): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute(PROJECT_PATH_DRAG_ATTRIBUTE, '')
  bindDropGuardListeners()
}

export function endProjectPathDrag(): void {
  if (typeof document === 'undefined') return
  document.documentElement.removeAttribute(PROJECT_PATH_DRAG_ATTRIBUTE)
}

export function isProjectPathDragActive(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.hasAttribute(PROJECT_PATH_DRAG_ATTRIBUTE)
}

/** 单次拖拽最多带多少条路径，避免巨型选区把 dataTransfer 撑爆。 */
const MAX_DRAG_PATHS = 200

type DataTransferLike = {
  effectAllowed?: string
  setData: (format: string, value: string) => void
  getData: (format: string) => string
}

/**
 * 可选行号载荷：md 链接形如 `path:42` 时随拖拽一起带过去，
 * 落点在面板里打开后定位到该行。无行号的文件树拖拽不写这个字段。
 */
export const PROJECT_PATH_DRAG_LINE_MIME = 'application/x-yworkbench-project-path-line'

export function writeProjectPathDragLine(dataTransfer: DataTransferLike, line: number): void {
  if (!Number.isFinite(line) || line <= 0) return
  dataTransfer.setData(PROJECT_PATH_DRAG_LINE_MIME, String(Math.floor(line)))
}

export function readProjectPathDragLine(dataTransfer: DataTransferLike | null | undefined): number | null {
  const raw = dataTransfer?.getData(PROJECT_PATH_DRAG_LINE_MIME)
  if (!raw) return null
  const line = Number.parseInt(raw, 10)
  return Number.isFinite(line) && line > 0 ? line : null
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
  beginProjectPathDrag()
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
