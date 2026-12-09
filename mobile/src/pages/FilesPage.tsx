import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { extensionOf, FilePreviewPanel, FilePreviewProvider, type PreviewFile } from 'workbench-file-preview'
import { ArrowLeftIcon, ChevronRightIcon, FileIcon, FolderIcon, RefreshIcon } from '../components/icons'
import { useFilePreviewServices } from '../lib/filePreviewHost'
import { type CachedFileContent, type CachedFileDir, type CachedFilesProject, emptyFilesProject } from '../services/local-store/types'
import { RemoteCallError } from '../services/remote-client/client'
import { getLocalStoreInstance, getRemoteClientInstance, useAppStore } from '../state/appStore'

/** 与协议 `fileListResultSchema` 对齐的最小形状。 */
type FileListResult = { projectId: string; dir: string | null; entries: { name: string; relativePath: string; kind: 'file' | 'directory'; isExcluded?: boolean }[]; skipped: number; rev: string }

function parentOf(dirKey: string): string | null {
  if (!dirKey) return null
  const index = dirKey.lastIndexOf('/')
  return index < 0 ? '' : dirKey.slice(0, index)
}

function baseName(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? path : path.slice(index + 1)
}

function formatClock(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * 项目文件浏览（只读，docs/todo/27）。
 *
 * 三条硬规则：
 * 1. 懒加载：只请求「当前路径 + 用户点开的文件」，绝不预扫。
 * 2. 脏推送只做失效标记：收到 `files.dirty` 不立刻请求，用户回来看时才重拉。
 * 3. rev 幂等：同一个 rev 命中就丢弃响应，不写库也不重渲染。
 *
 * 预览本身交给共享包（`workbench-file-preview`）：Markdown/代码/CSV/图片/PDF 与桌面同源渲染，
 * 这一页只负责「目录树 + 缓存 + 订阅 + 注入宿主能力」。
 */
export function FilesPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { projectId = '' } = useParams()
  const status = useAppStore((state) => state.status.status)
  const scopes = useAppStore((state) => state.scopes)
  const project = useAppStore((state) => state.projects.find((item) => item.id === projectId))
  const actions = useAppStore((state) => state.actions)
  /** `?path=` 来自项目页的「最近查看」：进来就看这个文件，不必从项目根逐层点。 */
  const requestedPath = useMemo(() => new URLSearchParams(location.search).get('path'), [location.search])

  const [cache, setCache] = useState<CachedFilesProject>(emptyFilesProject())
  const [cacheReady, setCacheReady] = useState(false)
  const [stack, setStack] = useState<string[]>([''])
  const [loadingDir, setLoadingDir] = useState<string | null>(null)
  /** 正在预览的文件路径；内容与形态由共享预览面板自己管理。 */
  const [previewPath, setPreviewPath] = useState<string | null>(requestedPath)
  /** 预览文件被外部改动时递增：面板据此重挂载并重取内容。 */
  const [previewRev, setPreviewRev] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [skipped, setSkipped] = useState(0)

  const cacheRef = useRef(cache)
  const persistTimer = useRef<number | null>(null)
  const client = useMemo(() => getRemoteClientInstance(), [])
  const canRead = scopes.includes('project:files:read')
  const offline = status !== 'ready'

  useEffect(() => {
    cacheRef.current = cache
  }, [cache])

  const dir = stack[stack.length - 1] ?? ''

  /** 单事务式的本地写入：内存立刻生效，落盘按 300ms 合并（避免每进一个目录就写一次库）。 */
  const commit = useCallback(
    (next: CachedFilesProject) => {
      cacheRef.current = next
      setCache(next)
      if (persistTimer.current !== null) window.clearTimeout(persistTimer.current)
      persistTimer.current = window.setTimeout(() => {
        persistTimer.current = null
        void getLocalStoreInstance()
          .setFileCache(projectId, cacheRef.current)
          .catch(() => undefined)
      }, 300)
    },
    [projectId],
  )

  const writeDir = useCallback(
    (dirKey: string, patch: Partial<CachedFileDir> & { entries: CachedFileDir['entries']; rev: string }) => {
      const current = cacheRef.current
      commit({
        ...current,
        dirs: { ...current.dirs, [dirKey]: { ...(current.dirs[dirKey] ?? {}), updatedAt: Date.now(), ...patch } },
      })
    },
    [commit],
  )

  const markDirty = useCallback(
    (dirKeys: string[], invalidateAll: boolean) => {
      const current = cacheRef.current
      if (invalidateAll) {
        const dirs: Record<string, CachedFileDir> = {}
        for (const [key, value] of Object.entries(current.dirs)) dirs[key] = { ...value, dirty: true }
        commit({ ...current, dirs })
        return
      }
      let changed = false
      const dirs = { ...current.dirs }
      for (const key of dirKeys) {
        const entry = dirs[key]
        if (!entry || entry.dirty) continue
        dirs[key] = { ...entry, dirty: true }
        changed = true
      }
      if (changed) commit({ ...current, dirs })
    },
    [commit],
  )

  const requestList = useCallback(
    async (dirKey: string) => {
      setLoadingDir(dirKey)
      setError(null)
      try {
        const result = (await client.request('project.files.list', { projectId, dir: dirKey === '' ? null : dirKey })) as FileListResult
        const cached = cacheRef.current.dirs[dirKey]
        setSkipped(result.skipped ?? 0)
        // rev 相同 = 列表等价：只清脏标记，不覆盖内容、不触发重渲染。
        if (cached && cached.rev === result.rev) {
          if (cached.dirty) writeDir(dirKey, { ...cached, dirty: false })
          return
        }
        writeDir(dirKey, { rev: result.rev, entries: result.entries, dirty: false })
      } catch (cause) {
        if (cause instanceof RemoteCallError && cause.code === 'PERMISSION_DENIED') setError('这台设备没有被授予「读取项目文件」权限，请到电脑端重新配对勾选。')
        else if (cause instanceof RemoteCallError && cause.code === 'NOT_FOUND') setError('项目或目录已不存在，可能已在电脑上被移除。')
        else setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setLoadingDir((current) => (current === dirKey ? null : current))
      }
    },
    [client, projectId, writeDir],
  )

  /** 进入目录：只在「没有缓存」或「收到过脏标记」时才真正请求（顺带刷一次父目录）。 */
  const enterDir = useCallback(
    (dirKey: string) => {
      const cached = cacheRef.current.dirs[dirKey]
      if (!cached || cached.dirty) void requestList(dirKey)
      const parent = parentOf(dirKey)
      if (parent !== null) void requestList(parent)
    },
    [requestList],
  )

  // 首屏：先读本地缓存（离线也能看），再按需要拉网络。
  useEffect(() => {
    let alive = true
    setCacheReady(false)
    setStack([''])
    // 从「最近查看」直链进来时首屏就要停在那个文件上，不要先空一下再打开。
    setPreviewPath(requestedPath)
    void getLocalStoreInstance()
      .getFileCache(projectId)
      .then((cached) => {
        if (!alive) return
        cacheRef.current = cached
        setCache(cached)
        setCacheReady(true)
      })
      .catch(() => alive && setCacheReady(true))
    return () => {
      alive = false
    }
  }, [projectId])

  // 进入目录时按需拉取（缓存命中就完全不出网络）。
  useEffect(() => {
    if (!cacheReady || !canRead || status !== 'ready') return
    enterDir(dir)
  }, [cacheReady, canRead, dir, enterDir, status])

  // 视口订阅：已展开的目录 + 正在预览的文件。退订交给卸载时的 all。
  useEffect(() => {
    if (!cacheReady || !canRead || status !== 'ready') return
    const files = previewPath ? [previewPath] : []
    void client.request('project.files.subscribe', { projectId, dirs: stack, files }).catch(() => undefined)
  }, [cacheReady, canRead, client, previewPath, projectId, stack, status])

  useEffect(() => {
    return () => {
      void client.request('project.files.unsubscribe', { all: true }).catch(() => undefined)
    }
  }, [client])

  // 脏事件：目录只打标记；正在预览的文件变了才重新取内容。
  useEffect(() => {
    return client.onEvent((event) => {
      if (event.event === 'files.dirty') {
        const data = event.data as { projectId?: string; dirs?: string[]; dropped?: number }
        if (data.projectId !== projectId) return
        const invalidateAll = Number(data.dropped ?? 0) > 0
        markDirty(data.dirs ?? [], invalidateAll)
        if (invalidateAll || (data.dirs ?? []).includes(dir)) void requestList(dir)
        return
      }
      if (event.event === 'files.changed') {
        const data = event.data as { projectId?: string; path?: string; rev?: string }
        if (data.projectId !== projectId || !data.path) return
        if (!previewPath || previewPath !== data.path) return
        setPreviewRev((value) => value + 1)
      }
    })
  }, [client, dir, markDirty, previewPath, projectId, requestList])

  const readCachedText = useCallback((path: string): CachedFileContent | null => cacheRef.current.files[path] ?? null, [])

  const writeCachedText = useCallback(
    (path: string, content: CachedFileContent) => {
      const current = cacheRef.current
      // 同 rev 命中就不写：避免「切来切去」反复触库与重渲染。
      const existing = current.files[path]
      if (existing && existing.rev === content.rev) return
      commit({ ...current, files: { ...current.files, [path]: content } })
    },
    [commit],
  )

  const openPreview = useCallback(
    (path: string) => {
      setPreviewPath(path)
      setPreviewRev((value) => value + 1)
      // 记一条「最近查看」：项目页与项目弹窗据此列出来。写库失败不影响预览本身。
      void actions.recordRecentFile(projectId, path)
    },
    [actions, projectId],
  )

  /**
   * 从项目页的「最近查看」直接进来：URL 带 path 就当场打开预览。
   * `location.key` 一起进依赖：即使 URL 一字不改，重新导航也算一次新的「直接查看」。
   */
  useEffect(() => {
    if (!requestedPath) return
    openPreview(requestedPath)
  }, [location.key, openPreview, requestedPath])

  /** 关闭预览顺手把 `?path` 从地址里抹掉，免得退出去再点同一条时地址没变化。 */
  const closePreview = useCallback(() => {
    setPreviewPath(null)
    if (requestedPath) navigate(`/files/${projectId}`, { replace: true })
  }, [navigate, projectId, requestedPath])

  const previewServices = useFilePreviewServices({ client, projectId, offline, readCachedText, writeCachedText, onOpenFile: openPreview })

  /**
   * 预览文件的类型由扩展名判定（远程列表只给 file/directory）：
   * 共享包的 registry 认扩展名，这里把路径/名字/语言（去点后缀）带过去。
   */
  const previewFile = useMemo<PreviewFile | null>(() => {
    if (!previewPath) return null
    return { path: previewPath, name: baseName(previewPath), kind: 'code', language: extensionOf(previewPath).replace('.', '') || 'text' }
  }, [previewPath])

  const currentDir = cache.dirs[dir]
  const entries = currentDir?.entries ?? []
  const cachedAt = currentDir?.updatedAt
  const breadcrumbs = stack.map((path, index) => ({ key: path, label: index === 0 ? (project?.name ?? '项目根') : baseName(path), index }))

  return (
    <div className="screen">
      <div className="screen-body">
        <div className="row between">
          <button type="button" className="icon-btn" onClick={() => (stack.length > 1 ? setStack(stack.slice(0, -1)) : navigate(-1))} aria-label="返回">
            <ArrowLeftIcon />
          </button>
          <div className="grow">
            <div className="screen-title">文件</div>
            <div className="screen-sub">{project?.name ?? projectId}</div>
          </div>
          <button type="button" className="icon-btn" disabled={offline || loadingDir === dir} onClick={() => void requestList(dir)} aria-label="刷新">
            <RefreshIcon />
          </button>
        </div>

        <div className="file-crumbs">
          {breadcrumbs.map((crumb) => (
            <button key={crumb.key || 'root'} type="button" className={crumb.index === stack.length - 1 ? 'file-crumb active' : 'file-crumb'} onClick={() => setStack(stack.slice(0, crumb.index + 1))}>
              {crumb.label}
            </button>
          ))}
        </div>

        {!canRead ? <div className="card tiny-note">这台设备未获得「读取项目文件」权限：请在电脑端设置页重新扫码配对，并勾选该权限。</div> : null}
        {offline ? <div className="card tiny-note">离线：现在看到的是本地缓存，连接电脑后才会更新。</div> : null}
        {error ? <div className="card tiny-note">{error}</div> : null}
        {skipped > 0 ? <div className="card tiny-note">目录条目很多，仅显示前 500 项。</div> : null}

        <div className="card list">
          {entries.length === 0 && loadingDir === dir ? (
            <div className="row file-empty">
              <span className="spin spin-sm" />
              <span className="tiny-note">读取中…</span>
            </div>
          ) : null}
          {entries.length === 0 && loadingDir !== dir ? <div className="file-empty tiny-note">{currentDir ? '这个目录是空的。' : '还没有加载到内容。'}</div> : null}
          {entries.map((entry) => (
            <button
              key={entry.relativePath}
              type="button"
              className="file-row"
              onClick={() => {
                if (entry.kind === 'directory') {
                  if (entry.isExcluded) {
                    setError('这个目录被项目排除规则跳过了，请在电脑上查看。')
                    return
                  }
                  setStack([...stack, entry.relativePath])
                  return
                }
                openPreview(entry.relativePath)
              }}
            >
              <span className="file-icon">{entry.kind === 'directory' ? <FolderIcon /> : <FileIcon />}</span>
              <span className="file-name">{entry.name}</span>
              {entry.kind === 'directory' ? <ChevronRightIcon /> : null}
            </button>
          ))}
        </div>

        {cachedAt ? <div className="tiny-note">缓存于 {formatClock(cachedAt)}</div> : null}
      </div>

      {previewFile ? (
        <div className="file-preview-sheet file-preview-sheet--panel">
          <FilePreviewProvider services={previewServices}>
            {/* key 带上 rev：外部改动后整块重挂载，避免旧内容与新内容混在同一个滚动容器里。 */}
            <FilePreviewPanel key={`${previewFile.path}:${previewRev}`} file={previewFile} onClose={closePreview} />
          </FilePreviewProvider>
        </div>
      ) : null}
    </div>
  )
}
