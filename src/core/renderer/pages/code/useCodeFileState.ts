import { type SetStateAction, useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectFileNodeKind, ProjectFilePreviewKind, ProjectFileReadResult } from '../../../shared/types'
import { toast } from '../../components/ui/toast'
import { translateCurrent } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import type { SaveStatus } from './code.types'
import { markMarkdownPreviewPerformance } from './markdownPreviewPerformance'

const SAVE_STATUS_RESET_DELAY_MS = 1600
/**
 * 外部变更兜底轮询间隔。主链路已是事件驱动（主进程 watcher 推送聚焦文件的内容变更），
 * 这里只兜 fs.watch 挂不上的环境（WSL 9P、权限受限）与宽限期断档，故取分钟级。
 */
const FILE_EXTERNAL_CHANGE_FALLBACK_POLL_MS = 60_000
const DIRTY_CHECK_DEBOUNCE_MS = 180
const MAX_FILE_NAVIGATION_HISTORY = 100

type ProjectFileNavigationHistory = {
  entries: string[]
  index: number
}

const fileNavigationHistoryByProjectId = new Map<string, ProjectFileNavigationHistory>()

/** 追加一条导航记录：返回 null 表示无需变更（空路径或与当前项相同）。 */
function appendNavigationHistory(current: ProjectFileNavigationHistory | undefined, relativePath: string): ProjectFileNavigationHistory | null {
  const normalizedPath = relativePath.trim()
  if (!normalizedPath) return null
  if (!current) return { entries: [normalizedPath], index: 0 }
  if (current.entries[current.index] === normalizedPath) return null
  const entries = [...current.entries.slice(0, current.index + 1), normalizedPath].slice(-MAX_FILE_NAVIGATION_HISTORY)
  return { entries, index: entries.length - 1 }
}

export type DiscardUnsavedConfirmState = {
  nextRelativePath: string
  forceReload: boolean
} | null

type UseCodeFileStateOptions = {
  projectId: string
  projectPath: string
  persistedLastCodeFile?: string
  /**
   * 是否参与全局单文件追踪（默认 true，主编辑区）。
   * 工作区复用面板的每个实例传 false：不写 lastCodeFile、不抢主进程 watcher 聚焦、
   * 不订阅外部变更，并使用实例内导航历史，避免多面板互相串台。
   */
  trackGlobal?: boolean
  onBeforeOpenFile?: () => void
  onDidOpenFile?: (file: ProjectFileReadResult) => void
}

type ActiveCodeFile = Omit<ProjectFileReadResult, 'content' | 'encoding'> & {
  kind: ProjectFilePreviewKind
  /** 仅 kind==='excluded' 时有效：记录被排除条目是目录还是文件，供解释视图展示。 */
  excludedNodeKind?: ProjectFileNodeKind
  /** 仅 kind==='excluded' 时有效：排除来源（全局忽略 / 项目排除）。 */
  excludedBy?: 'global' | 'project'
}

function toActiveCodeFile(result: ProjectFileReadResult): ActiveCodeFile {
  return {
    relativePath: result.relativePath,
    size: result.size,
    mtimeMs: result.mtimeMs,
    language: result.language,
    kind: result.kind,
    mimeType: result.mimeType,
    unsupportedReason: result.unsupportedReason,
  }
}

function hashTextContent(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function useCodeFileState({ projectId, projectPath, persistedLastCodeFile, trackGlobal = true, onBeforeOpenFile, onDidOpenFile }: UseCodeFileStateOptions) {
  const setProjectLastCodeFile = useAppStore((s) => s.setProjectLastCodeFile)
  const [activeFile, setActiveFile] = useState<ActiveCodeFile | null>(null)
  const [editorValue, setEditorValueState] = useState('')
  const [activeRelativePath, setActiveRelativePath] = useState<string | null>(null)
  const [isReading, setIsReading] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  // 只读保存失败的定位路径：非空时错误通知附带「查看」动作（在文件管理器中选中该文件）。
  const [saveErrorRevealPath, setSaveErrorRevealPath] = useState<string | null>(null)
  const [hasExternalChange, setHasExternalChange] = useState(false)
  const [isReloadingFromDisk, setIsReloadingFromDisk] = useState(false)
  const [discardUnsavedConfirm, setDiscardUnsavedConfirm] = useState<DiscardUnsavedConfirmState>(null)
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false)
  const [savedContentFingerprint, setSavedContentFingerprint] = useState(0)
  const [savedContentLength, setSavedContentLength] = useState(0)
  const [binarySourceUrl, setBinarySourceUrl] = useState<string | null>(null)
  /** PDF 预览需要完整字节（pdfjs），单独持有；其他二进制类型只留流式 URL。 */
  const [binaryPdfBytes, setBinaryPdfBytes] = useState<Uint8Array | null>(null)
  const discardUnsavedResolverRef = useRef<((proceed: boolean) => void) | null>(null)
  const openRequestSeqRef = useRef(0)
  const mountedRef = useRef(true)
  // 当前编辑缓冲区的即时快照（文件路径 + 内容）。
  // 用于识别「已确认丢弃、但磁盘读取仍在飞」这段窗口里用户又继续输入的情况——
  // 那段新输入没经过任何确认，不能被读取结果静默覆盖。
  const latestBufferRef = useRef<{ path: string | null; value: string }>({ path: null, value: '' })

  // 面板实例（trackGlobal=false）用实例内导航历史，避免多面板与主区 Alt+←/→ 串台。
  const localNavHistoryRef = useRef<ProjectFileNavigationHistory>({ entries: [], index: -1 })
  const getNavHistory = useCallback(() => (trackGlobal ? fileNavigationHistoryByProjectId.get(projectId) : localNavHistoryRef.current), [projectId, trackGlobal])
  const recordFileNavigation = useCallback(
    (relativePath: string) => {
      const next = appendNavigationHistory(getNavHistory(), relativePath)
      if (!next) return
      if (trackGlobal) fileNavigationHistoryByProjectId.set(projectId, next)
      else localNavHistoryRef.current = next
    },
    [getNavHistory, projectId, trackGlobal],
  )

  const isDirty = hasUnsavedChanges

  const setEditorValue = useCallback((value: SetStateAction<string>) => {
    setHasUnsavedChanges(true)
    setEditorValueState(value)
  }, [])

  // 镜像最新缓冲区，供 openFile 的异步窗口做「是否又有人输入过」判定。
  useEffect(() => {
    latestBufferRef.current = { path: activeRelativePath, value: editorValue }
  }, [activeRelativePath, editorValue])

  const resolveDiscardUnsavedConfirm = useCallback((proceed: boolean) => {
    const resolve = discardUnsavedResolverRef.current
    discardUnsavedResolverRef.current = null
    setDiscardUnsavedConfirm(null)
    resolve?.(proceed)
  }, [])

  const requestDiscardUnsavedConfirm = useCallback((nextRelativePath: string, forceReload: boolean): Promise<boolean> => {
    return new Promise((resolve) => {
      const previousResolve = discardUnsavedResolverRef.current
      if (previousResolve) {
        previousResolve(false)
      }
      discardUnsavedResolverRef.current = resolve
      setDiscardUnsavedConfirm({ nextRelativePath, forceReload })
    })
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openRequestSeqRef.current += 1
      const resolve = discardUnsavedResolverRef.current
      discardUnsavedResolverRef.current = null
      resolve?.(false)
    }
  }, [])

  const openFile = useCallback(
    async (relativePath: string, forceReload = false, navigationHistoryIndex?: number): Promise<boolean> => {
      if (activeRelativePath === relativePath && !forceReload) return true
      if (isDirty && activeRelativePath && activeRelativePath !== relativePath) {
        const proceed = await requestDiscardUnsavedConfirm(relativePath, forceReload)
        if (!proceed) return false
      }

      onBeforeOpenFile?.()
      // 确认丢弃后、读取返回前仍可能在原文件里继续输入，先记下此刻的缓冲区。
      const outgoingPath = activeRelativePath
      const outgoingBuffer = latestBufferRef.current
      const requestSeq = openRequestSeqRef.current + 1
      openRequestSeqRef.current = requestSeq

      setIsReading(true)
      setReadError(null)
      setSaveError(null)
      setSaveErrorRevealPath(null)
      setSaveStatus('idle')
      markMarkdownPreviewPerformance('file.read.start')

      try {
        const result = await window.electronAPI.readProjectFile(projectPath, relativePath)
        if (!mountedRef.current || openRequestSeqRef.current !== requestSeq) return false

        // 读取在飞期间原文件又被编辑：这段输入未经确认，放弃本次切换，
        // 保持原文件内容与未保存状态不变，避免静默丢失。
        const settledBuffer = latestBufferRef.current
        if (outgoingPath && outgoingPath !== relativePath && settledBuffer.path === outgoingPath && settledBuffer.value !== outgoingBuffer.value) {
          return false
        }

        const isBinaryKind = result.kind === 'image' || result.kind === 'pdf' || result.kind === 'video' || result.kind === 'audio'
        // docx 预览由 FileDocxViewer 自带双模式（默认快速预览按需读取源文件，精准渲染在主进程转换），
        // 读取链路只返回 kind，不构造 binary data URL。
        const isNonEditableKind = isBinaryKind || result.kind === 'docx'
        const isUnsupportedKind = result.kind === 'unsupported'

        setActiveFile(toActiveCodeFile(result))
        setActiveRelativePath(result.relativePath)

        if (isNonEditableKind && !isBinaryKind) {
          setBinarySourceUrl(null)
          setBinaryPdfBytes(null)
          setEditorValueState('')
          setSavedContentFingerprint(0)
          setSavedContentLength(0)
        } else if (isBinaryKind) {
          // 二进制预览不再整读 base64：图片/音视频拿流式 URL（支持 Range），PDF 拿字节。
          setEditorValueState('')
          setSavedContentFingerprint(0)
          setSavedContentLength(0)
          setBinarySourceUrl(null)
          setBinaryPdfBytes(null)
          if (result.kind === 'pdf') {
            const bytes = await window.electronAPI.readProjectFileBinaryBytes(projectPath, result.relativePath)
            if (!mountedRef.current || openRequestSeqRef.current !== requestSeq) return false
            setBinaryPdfBytes(bytes.bytes)
          } else {
            const stream = await window.electronAPI.prepareProjectFileBinaryStream(projectPath, result.relativePath)
            if (!mountedRef.current || openRequestSeqRef.current !== requestSeq) return false
            setBinarySourceUrl(stream.url)
          }
        } else if (isUnsupportedKind) {
          setBinarySourceUrl(null)
          setBinaryPdfBytes(null)
          setEditorValueState('')
          setSavedContentFingerprint(0)
          setSavedContentLength(0)
        } else {
          setBinarySourceUrl(null)
          setBinaryPdfBytes(null)
          setEditorValueState(result.content)
          const contentFingerprint = hashTextContent(result.content)
          setSavedContentFingerprint(contentFingerprint)
          setSavedContentLength(result.content.length)
        }

        setHasUnsavedChanges(false)
        setHasExternalChange(false)
        onDidOpenFile?.(result)
        if (trackGlobal) void setProjectLastCodeFile(projectId, result.relativePath)
        if (navigationHistoryIndex === undefined) {
          recordFileNavigation(result.relativePath)
        } else {
          const history = getNavHistory()
          if (history?.entries[navigationHistoryIndex] === result.relativePath) {
            history.index = navigationHistoryIndex
          }
        }
        return true
      } catch (error) {
        if (!mountedRef.current || openRequestSeqRef.current !== requestSeq) return false
        setReadError(error instanceof Error ? error.message : String(error))
        if (trackGlobal && (forceReload || persistedLastCodeFile === relativePath)) {
          void setProjectLastCodeFile(projectId, undefined)
        }
        return false
      } finally {
        markMarkdownPreviewPerformance('file.read.end')
        if (mountedRef.current && openRequestSeqRef.current === requestSeq) {
          setIsReading(false)
        }
      }
    },
    [activeRelativePath, getNavHistory, isDirty, onBeforeOpenFile, onDidOpenFile, persistedLastCodeFile, projectId, projectPath, recordFileNavigation, requestDiscardUnsavedConfirm, setProjectLastCodeFile, trackGlobal],
  )

  const openExcludedEntry = useCallback(
    async (relativePath: string, nodeKind: ProjectFileNodeKind, excludedBy?: 'global' | 'project'): Promise<boolean> => {
      const normalizedPath = relativePath.trim()
      if (!normalizedPath) return false
      if (activeRelativePath === normalizedPath) return true
      if (isDirty && activeRelativePath) {
        const proceed = await requestDiscardUnsavedConfirm(normalizedPath, false)
        if (!proceed) return false
      }

      onBeforeOpenFile?.()
      const requestSeq = openRequestSeqRef.current + 1
      openRequestSeqRef.current = requestSeq

      setActiveFile({
        relativePath: normalizedPath,
        size: 0,
        mtimeMs: 0,
        language: '',
        kind: 'excluded',
        excludedNodeKind: nodeKind,
        excludedBy,
        mimeType: undefined,
      })
      setActiveRelativePath(normalizedPath)
      setBinarySourceUrl(null)
      setBinaryPdfBytes(null)
      setEditorValueState('')
      setSavedContentFingerprint(0)
      setSavedContentLength(0)
      setHasUnsavedChanges(false)
      setHasExternalChange(false)
      setReadError(null)
      setSaveStatus('idle')
      setSaveError(null)
      setSaveErrorRevealPath(null)
      return true
    },
    [activeRelativePath, isDirty, onBeforeOpenFile, requestDiscardUnsavedConfirm],
  )

  // 读取 / 保存错误与外部变更重载改为通知提醒，仅在状态出现或变化时弹一次。
  const previousReadErrorRef = useRef<string | null>(null)
  const previousSaveErrorRef = useRef<string | null>(null)
  const previousReloadingFromDiskRef = useRef(false)

  useEffect(() => {
    if (readError && previousReadErrorRef.current !== readError) {
      toast.error(readError, { durationMs: 5000 })
    }
    previousReadErrorRef.current = readError
  }, [readError])

  useEffect(() => {
    if (saveError && previousSaveErrorRef.current !== saveError) {
      // 只读保存失败：通知附带「查看」动作，直接在文件管理器中选中该文件，让用户自行处理属性。
      if (saveErrorRevealPath) {
        toast.error(saveError, {
          // 默认 3.2s 对带动作的通知偏短：给 5s，留出看到并点击「查看」的时间。
          durationMs: 5000,
          actions: [
            {
              label: translateCurrent('codeWorkspace.revealFileInFileManager'),
              onAction: () => {
                void window.electronAPI.revealProjectFileInFileManager(projectPath, saveErrorRevealPath)
              },
            },
          ],
        })
      } else {
        toast.error(saveError, { durationMs: 5000 })
      }
    }
    previousSaveErrorRef.current = saveError
  }, [projectPath, saveError, saveErrorRevealPath])

  useEffect(() => {
    if (isReloadingFromDisk && !previousReloadingFromDiskRef.current) {
      toast.info(translateCurrent('codeWorkspace.reloadingChangedFile'))
    }
    previousReloadingFromDiskRef.current = isReloadingFromDisk
  }, [isReloadingFromDisk])

  // 外部变更且存在未保存修改：以不自动消失的通知提供「保留修改 / 重新加载」两个操作，替代原 banner。
  const externalChangeToastIdRef = useRef<number | null>(null)
  // 已针对某个磁盘 mtime 弹过外部变更通知；通知被关闭后同一 mtime 不再重复弹，避免轮询轰炸。
  const lastNotifiedExternalMtimeRef = useRef<number | null>(null)
  // 同一时刻只允许一次磁盘核对在飞，避免事件与兜底轮询重叠触发。
  const externalChangeInFlightRef = useRef(false)

  useEffect(() => {
    return () => {
      if (externalChangeToastIdRef.current != null) {
        toast.dismiss(externalChangeToastIdRef.current)
        externalChangeToastIdRef.current = null
      }
    }
  }, [])

  const navigateFileHistory = useCallback(
    async (direction: -1 | 1): Promise<boolean> => {
      const history = getNavHistory()
      if (!history) return false
      const nextIndex = history.index + direction
      const nextPath = history.entries[nextIndex]
      if (!nextPath) return false
      return openFile(nextPath, false, nextIndex)
    },
    [getNavHistory, openFile],
  )

  const handleSave = useCallback(async () => {
    if (!activeRelativePath || !activeFile) return
    if (activeFile.kind !== 'text' && activeFile.kind !== 'markdown' && activeFile.kind !== 'html') return
    if (!isDirty) return

    setSaveStatus('saving')
    setSaveError(null)
    setSaveErrorRevealPath(null)

    try {
      // 外部已变更（hasExternalChange）时用户保存是明确要覆盖磁盘版本，跳过 mtime 冲突校验。
      const expectedMtimeMs = hasExternalChange ? undefined : activeFile.mtimeMs
      const result = await window.electronAPI.writeProjectFile(projectPath, activeRelativePath, editorValue, expectedMtimeMs)
      const contentFingerprint = hashTextContent(editorValue)
      setActiveFile((prev) =>
        prev
          ? {
              ...prev,
              size: result.size,
              mtimeMs: result.mtimeMs,
            }
          : prev,
      )
      setSavedContentFingerprint(contentFingerprint)
      setSavedContentLength(editorValue.length)
      setHasUnsavedChanges(false)
      setSaveStatus('saved')
      setHasExternalChange(false)
      window.setTimeout(() => {
        setSaveStatus((current) => (current === 'saved' ? 'idle' : current))
      }, SAVE_STATUS_RESET_DELAY_MS)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setSaveStatus('error')
      // 只读文件（主进程 EPERM + access 探测命中）：把稳定文案映射成本地化提示，并附带「查看」动作入口。
      const isReadOnlySaveError = message.includes('read-only')
      setSaveError(isReadOnlySaveError ? translateCurrent('codeWorkspace.saveErrorReadOnly') : message)
      setSaveErrorRevealPath(isReadOnlySaveError ? activeRelativePath : null)
      // 通知被关闭后保存遇到 mtime 冲突：重新激活「保留 / 重载」入口，避免用户被堵死。
      if (message.includes('File has changed on disk')) {
        lastNotifiedExternalMtimeRef.current = null
        setHasExternalChange(true)
      }
    }
  }, [activeFile, activeRelativePath, editorValue, hasExternalChange, isDirty, projectPath])

  // 通知 action 使用 ref 调用最新 handleSave，避免通知显示期间继续编辑导致保存旧内容。
  const latestHandleSaveRef = useRef(handleSave)
  useEffect(() => {
    latestHandleSaveRef.current = handleSave
  }, [handleSave])

  useEffect(() => {
    if (hasExternalChange && activeRelativePath) {
      if (externalChangeToastIdRef.current != null) return
      externalChangeToastIdRef.current = toast.warning(translateCurrent('codeWorkspace.externalChange'), {
        durationMs: 0,
        // 该通知需要用户二选一，不允许通过 × 关闭绕过决策。
        closable: false,
        onDismiss: () => {
          externalChangeToastIdRef.current = null
          // 通知仅能通过「保留 / 重载」动作关闭；关闭后同步清理外部变更状态，后续保存恢复 mtime 冲突保护。
          setHasExternalChange(false)
        },
        actions: [
          {
            // 保留修改 = 把当前编辑内容写回磁盘，避免被外部版本覆盖。
            label: translateCurrent('codeWorkspace.keepMyChanges'),
            onAction: () => {
              void latestHandleSaveRef.current()
            },
          },
          {
            label: translateCurrent('codeWorkspace.reloadFromDisk'),
            variant: 'primary',
            onAction: () => {
              void openFile(activeRelativePath, true)
            },
          },
        ],
      })
      return
    }

    if (externalChangeToastIdRef.current != null) {
      toast.dismiss(externalChangeToastIdRef.current)
      externalChangeToastIdRef.current = null
    }
  }, [activeRelativePath, hasExternalChange, openFile])

  useEffect(() => {
    if (!hasUnsavedChanges) return
    const timer = window.setTimeout(() => {
      const matchesSavedSnapshot = editorValue.length === savedContentLength && hashTextContent(editorValue) === savedContentFingerprint
      if (matchesSavedSnapshot) {
        setHasUnsavedChanges(false)
      }
    }, DIRTY_CHECK_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [editorValue, hasUnsavedChanges, savedContentFingerprint, savedContentLength])

  // 外部变更核对：比较磁盘 mtime 与内存基线，再按 dirty 分流（提示 / 自动重载）。
  const checkExternalChange = useCallback(async () => {
    if (!activeRelativePath || !activeFile) return
    // 被排除条目解释视图没有真实文件内容，不参与外部变更核对。
    if (activeFile.kind === 'excluded') return
    if (externalChangeInFlightRef.current) return
    externalChangeInFlightRef.current = true
    try {
      const stat = await window.electronAPI.statProjectFile(projectPath, activeRelativePath)
      if (Math.abs(stat.mtimeMs - activeFile.mtimeMs) <= 0.001) {
        lastNotifiedExternalMtimeRef.current = null
        return
      }

      if (isDirty) {
        // 同一磁盘 mtime 只提醒一次；通知被关闭后不再重复弹，直到用户保存/重载或文件再次变化。
        if (lastNotifiedExternalMtimeRef.current !== stat.mtimeMs) {
          lastNotifiedExternalMtimeRef.current = stat.mtimeMs
          setHasExternalChange(true)
        }
        return
      }

      setIsReloadingFromDisk(true)
      await openFile(activeRelativePath, true)
    } catch {
      // 忽略 stat/read 的瞬时错误（文件正被移动、权限抖动），下一次触发再试。
    } finally {
      externalChangeInFlightRef.current = false
      setIsReloadingFromDisk(false)
    }
  }, [activeFile, activeRelativePath, isDirty, openFile, projectPath])

  // 订阅与定时器通过 ref 调用最新实现，避免因 isDirty 每次输入抖动而重建监听。
  const latestCheckExternalChangeRef = useRef(checkExternalChange)
  useEffect(() => {
    latestCheckExternalChangeRef.current = checkExternalChange
  }, [checkExternalChange])

  // 无文件 / 排除项：清掉可能残留的外部变更提示。
  useEffect(() => {
    if (!activeRelativePath || !activeFile) {
      setHasExternalChange(false)
      return
    }
    if (activeFile.kind === 'excluded') {
      setHasExternalChange(false)
    }
  }, [activeFile, activeRelativePath])

  // 把当前打开的文件注册为主进程 watcher 的聚焦目标，并订阅其外部变更推送。
  // 依赖只到「文件切换」粒度：切文件才重挂，编辑过程中不重建。
  useEffect(() => {
    if (!trackGlobal) return
    if (!projectPath) return
    const relativePath = activeFile?.kind === 'excluded' ? null : activeRelativePath
    void window.electronAPI.focusProjectFile(projectPath, relativePath)
    const unsubscribe = window.electronAPI.onProjectFileExternalChange((event) => {
      if (event.projectPath !== projectPath) return
      if (!relativePath || event.relativePath !== relativePath) return
      void latestCheckExternalChangeRef.current()
    })
    return unsubscribe
  }, [activeFile?.kind, activeRelativePath, projectPath, trackGlobal])

  // 打开/切换文件后先核对一次，覆盖「读取完成到聚焦生效之间已发生变更」的窗口。
  useEffect(() => {
    if (!trackGlobal) return
    if (!activeRelativePath) return
    void latestCheckExternalChangeRef.current()
  }, [activeRelativePath, trackGlobal])

  // 低频兜底：事件主链路失效（watcher 挂不上、宽限期断档）时仍能发现外部变更。
  useEffect(() => {
    if (!trackGlobal) return
    if (!activeRelativePath || !activeFile || activeFile.kind === 'excluded') return
    const timer = window.setInterval(() => {
      void latestCheckExternalChangeRef.current()
    }, FILE_EXTERNAL_CHANGE_FALLBACK_POLL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [activeFile, activeRelativePath, trackGlobal])

  const saveText = saveStatus === 'saving' ? translateCurrent('common.saving') : saveStatus === 'saved' ? translateCurrent('codeWorkspace.saved') : translateCurrent('codeWorkspace.save')
  const saveIndicatorText = !activeRelativePath
    ? translateCurrent('codeWorkspace.noFileSelected')
    : saveStatus === 'saving'
      ? translateCurrent('common.saving')
      : saveStatus === 'saved'
        ? translateCurrent('codeWorkspace.saved')
        : isDirty
          ? translateCurrent('codeWorkspace.unsavedChanges')
          : translateCurrent('codeWorkspace.allChangesSaved')
  const saveIndicatorToneClass = saveStatus === 'error' ? 'text-[color:var(--color-destructive)]' : saveStatus === 'saving' || isDirty ? 'text-[color:var(--color-warning)]' : 'text-[color:var(--color-muted-foreground)]'

  return {
    activeFile,
    activeKind: activeFile?.kind ?? 'text',
    binarySourceUrl,
    binaryPdfBytes,
    editorValue,
    setEditorValue,
    activeRelativePath,
    isReading,
    readError,
    saveStatus,
    saveError,
    isReloadingFromDisk,
    discardUnsavedConfirm,
    resolveDiscardUnsavedConfirm,
    isDirty,
    openFile,
    openExcludedEntry,
    navigateFileHistory,
    handleSave,
    saveText,
    saveIndicatorText,
    saveIndicatorToneClass,
  }
}
