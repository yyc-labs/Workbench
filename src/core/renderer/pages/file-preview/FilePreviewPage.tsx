import type { Editor } from '@milkdown/core'
import { Check, Copy, ExternalLink, FileSearch, FileText, FolderOpen, History, Menu, RefreshCw, Save, Search, Trash2 } from 'lucide-react'
import { type MouseEvent, type PointerEvent, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppHeaderPortal } from '../../app/AppHeaderSlots'
import { AppRouteHeader } from '../../components/AppRouteHeader'
import { useBrowserPanelDockSlot } from '../../components/browser-panel/useBrowserPanelDockSlot'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { MarkdownPreviewFontSizeControl, useMarkdownPreviewFontSize } from '../../components/MarkdownPreviewFontSizeControl'
import { MarkdownPreviewSideGapControl, useMarkdownPreviewSideGap } from '../../components/MarkdownPreviewSideGapControl'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { SidebarRailButton } from '../../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { toast } from '../../components/ui/toast'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { useComponentGapFlush } from '../../hooks/useComponentGapFlush'
import { useCtrlWheelFontSize } from '../../hooks/useCtrlWheelFontSize'
import { useI18n } from '../../i18n'
import { MARKDOWN_PREVIEW_FONT_SIZE_STEP, normalizeMarkdownPreviewFontSize } from '../../lib/markdownPreviewFontSize'
import { clampMonacoEditorFontSize, readMonacoEditorFontSizePreference, writeMonacoEditorFontSizePreference } from '../../lib/monacoFontPreference'
import { useAppStore } from '../../stores/appStore'
import type { FilePreviewDisplayMode } from '../../stores/appStore.filePreviewSlice'
import { copyTextToClipboard } from '../code/code.clipboard'
import { splitMarkdownFrontmatterRaw } from '../code/code.frontmatterParser'
import { FileDocxViewer } from '../code/viewers/docx/FileDocxViewer'
import { ToolbarPopover } from '../sessions/ToolbarPopover'
import { FilePreviewFindBar } from './FilePreviewFindBar'
import { FilePreviewCodeSurface, type FilePreviewCodeSurfaceHandle, FilePreviewCsvSurface, FilePreviewHtmlSurface, FilePreviewImageSurface, FilePreviewMediaSurface, FilePreviewPdfSurface, useFilePreviewBinarySource } from './filePreviewViewers'
import { MarkdownDocumentReadOnlyPreview } from './MarkdownDocumentReadOnlyPreview'
import { MarkdownDocumentRichEditorLazy } from './MarkdownDocumentRichEditor.lazy'
import { MarkdownDocumentSourceEditor } from './MarkdownDocumentSourceEditor'
import { MarkdownFormatCascader } from './MarkdownFormatCascader'
import { MarkdownFrontmatterMetaEditor } from './MarkdownFrontmatterMetaEditor'
import type { getMarkdownDocumentSelectionContext } from './markdownDocumentCommands'
import { type FilePreviewFindTarget, useFilePreviewFind } from './useFilePreviewFind'
import { useMarkdownDocumentScrollSync } from './useMarkdownDocumentScrollSync'

const FILE_PREVIEW_SIDEBAR_DEFAULT_WIDTH = 260
const FILE_PREVIEW_SIDEBAR_MIN_WIDTH = 200
const FILE_PREVIEW_SIDEBAR_MAX_WIDTH = 420
const FILE_PREVIEW_SIDEBAR_MIN_REST_WIDTH = 480
// 与 Code 页同一阈值：窄视口下右侧放不下第三列，浏览器面板退回悬浮形态。
const BROWSER_PANEL_DOCK_MIN_VIEWPORT_QUERY = '(max-width: 960px)'

type FormatMenuState = {
  x: number
  y: number
  editor: Editor
  selectionContext: ReturnType<typeof getMarkdownDocumentSelectionContext>
}

type RichEditorSession = {
  key: string
  initialMarkdown: string
  sequence: number
}

function modeLabel(mode: FilePreviewDisplayMode, kind: string, t: ReturnType<typeof useI18n>['t']): string {
  if (mode === 'split') return t('filePreview.split')
  if (mode === 'edit') return kind === 'csv' || kind === 'html' ? t('filePreview.source') : t('filePreview.edit')
  if (mode === 'rich') return t('markdownDocument.rich')
  if (mode === 'source') return kind === 'markdown' ? t('markdownDocument.source') : t('filePreview.source')
  if (kind === 'csv') return t('filePreview.table')
  if (kind === 'html') return t('filePreview.render')
  return t('filePreview.preview')
}

export function FilePreviewPage() {
  const { t, formatDateTime } = useI18n()
  const goBack = useBackToPreviousRoute('/')
  const isFlushLayout = useComponentGapFlush()
  const history = useAppStore((state) => state.filePreviewHistory)
  const active = useAppStore((state) => state.filePreviewActive)
  const value = useAppStore((state) => state.filePreviewValue)
  const mode = useAppStore((state) => state.filePreviewMode)
  const dirty = useAppStore((state) => state.filePreviewDirty)
  const loading = useAppStore((state) => state.filePreviewLoading)
  const saving = useAppStore((state) => state.filePreviewSaving)
  const error = useAppStore((state) => state.filePreviewError)
  const conflict = useAppStore((state) => state.filePreviewConflict)
  const compatibility = useAppStore((state) => state.filePreviewCompatibility)
  const complexity = useAppStore((state) => state.filePreviewComplexity)
  const setValue = useAppStore((state) => state.setFilePreviewValue)
  const setMode = useAppStore((state) => state.setFilePreviewMode)
  const save = useAppStore((state) => state.saveFilePreview)
  const reload = useAppStore((state) => state.reloadFilePreview)
  const loadHistory = useAppStore((state) => state.loadFilePreviewHistory)
  const openFile = useAppStore((state) => state.openFilePreview)
  const removeHistory = useAppStore((state) => state.removeFilePreviewHistory)
  const clearHistory = useAppStore((state) => state.clearFilePreviewHistory)

  const pageRootRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const richEditorRef = useRef<Editor | null>(null)
  const flushRichEditorRef = useRef<(() => string | null) | null>(null)
  const richFindRootRef = useRef<HTMLDivElement>(null)
  const csvFindRootRef = useRef<HTMLDivElement>(null)
  const codeSurfaceRef = useRef<FilePreviewCodeSurfaceHandle>(null)
  const restoredHistoryRef = useRef(false)
  const discardingRef = useRef(false)
  const [query, setQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle')
  const [copyRun, setCopyRun] = useState(0)
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current)
    },
    [],
  )
  // 折叠状态与宽度走 Code 页同一公共层：长按折叠按钮拖拽调宽，宽度按 pane 持久化。
  const {
    collapsed: sidebarCollapsed,
    setCollapsed: setSidebarCollapsed,
    width: sidebarWidth,
    isResizing: isSidebarResizing,
    startResize: startSidebarResize,
  } = useProjectSidebar({ pane: 'file-preview', defaultWidth: FILE_PREVIEW_SIDEBAR_DEFAULT_WIDTH, minWidth: FILE_PREVIEW_SIDEBAR_MIN_WIDTH, maxWidth: FILE_PREVIEW_SIDEBAR_MAX_WIDTH, minRestWidth: FILE_PREVIEW_SIDEBAR_MIN_REST_WIDTH })
  const sidebarRef = useRef<HTMLElement | null>(null)
  // 折叠轨上「最近文件」条目的锚点：点条目弹出悬浮卡（同 Code 页文件树卡），null = 卡片关闭。
  const [historyCardAnchor, setHistoryCardAnchor] = useState<HTMLElement | null>(null)
  const [isNarrowViewport, setIsNarrowViewport] = useState(() => window.matchMedia(BROWSER_PANEL_DOCK_MIN_VIEWPORT_QUERY).matches)
  // 内置浏览器面板（Ctrl+B）：面板本体挂在 App 壳层，本页只提供右侧第三列槽位，
  // 停靠时预留布局宽度，与 Code 页一致。
  const { docked: browserPanelDocked, dockWidth: browserPanelDockWidth, slotRef: browserPanelDockSlotRef } = useBrowserPanelDockSlot({ enabled: !isNarrowViewport, flush: isFlushLayout, gestureToggle: true })
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null)
  const [pendingRemovePath, setPendingRemovePath] = useState<string | null>(null)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [formatMenu, setFormatMenu] = useState<FormatMenuState | null>(null)
  const [richEditorSession, setRichEditorSession] = useState<RichEditorSession | null>(null)
  const [markdownPreviewFontSize, setMarkdownPreviewFontSize] = useMarkdownPreviewFontSize()
  const [markdownPreviewSideGap, setMarkdownPreviewSideGap] = useMarkdownPreviewSideGap()
  const contentAreaRef = useRef<HTMLElement | null>(null)
  // Ctrl+滚轮改字号：md 预览走预览字号偏好，Monaco 走编辑器字号偏好（split 两者同步）。
  useCtrlWheelFontSize(
    contentAreaRef,
    (direction) => {
      const showPreview = active?.kind === 'markdown' && (mode === 'preview' || mode === 'split')
      if (showPreview) setMarkdownPreviewFontSize(normalizeMarkdownPreviewFontSize(markdownPreviewFontSize + direction * MARKDOWN_PREVIEW_FONT_SIZE_STEP))
      const hasMonaco = active?.kind === 'text' || active?.kind === 'csv' || active?.kind === 'html' || (active?.kind === 'markdown' && (mode === 'edit' || mode === 'source' || mode === 'split'))
      if (hasMonaco) writeMonacoEditorFontSizePreference(clampMonacoEditorFontSize(readMonacoEditorFontSizePreference() + direction))
    },
    `${active?.kind ?? ''}:${mode}`,
  )
  const handleCopyContent = useCallback(async () => {
    const copied = await copyTextToClipboard(value)
    if (copied) {
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current)
      setCopyRun((run) => run + 1)
      setCopyState('copied')
      copyResetTimerRef.current = setTimeout(() => setCopyState('idle'), 1800)
      toast.success(t('common.copied'))
    } else {
      toast.error(t('codeFileTree.copyFailed'))
    }
  }, [t, value])

  const canEdit = active?.content != null
  const isDirty = dirty || Boolean(active && active.content !== null && value !== active.content)
  const binary = useFilePreviewBinarySource(active)
  const displayName = useMemo(() => (active ? (active.path.split(/[\\/]/).filter(Boolean).pop() ?? active.path) : ''), [active])
  const scrollMode = mode === 'rich' ? 'preview' : mode === 'source' ? 'edit' : 'split'
  const { previewRef, handleEditorScroll } = useMarkdownDocumentScrollSync(scrollMode, editorRef, active?.path ?? null)

  const findTarget = useMemo<FilePreviewFindTarget>(() => {
    if (!active) return 'none'
    if (active.kind === 'text') return 'monaco'
    if (active.kind === 'csv') return mode === 'edit' ? 'monaco' : 'dom'
    if (active.kind === 'html') return mode === 'edit' ? 'monaco' : 'none'
    if (active.kind === 'markdown') return mode === 'source' ? 'textarea' : 'dom'
    return 'none'
  }, [active, mode])
  const getFindDomRoot = useCallback(() => {
    if (!active) return null
    if (active.kind === 'csv') return csvFindRootRef.current
    if (active.kind === 'markdown' && mode === 'rich') return richFindRootRef.current
    return previewRef.current
  }, [active, mode, previewRef])
  const openEditorFind = useCallback(() => {
    codeSurfaceRef.current?.openFind()
  }, [])
  const { findVisible, findQuery, setFindQuery, findMatchCount, activeFindMatchIndex, findInputRef, openFind, closeFind, goToNextFindMatch, goToPreviousFindMatch } = useFilePreviewFind({
    target: findTarget,
    getDomRoot: getFindDomRoot,
    value,
    textareaRef: editorRef,
    openEditorFind,
  })

  useEffect(() => {
    closeFind()
  }, [active?.path, mode, closeFind])

  // 富文本会话始终基于剥离 frontmatter 后的正文：frontmatter 原样保留，Milkdown 只编辑正文。
  const richSession = useMemo(() => {
    if (richEditorSession) return richEditorSession
    if (mode !== 'rich' || !active) return null
    const split = splitMarkdownFrontmatterRaw(value)
    return { key: `${active.path}:${active.mtimeMs}`, initialMarkdown: split.body, sequence: 0 }
  }, [active, mode, richEditorSession, value])
  // flush / markdownUpdated 回填时都从最新 value 里取当前 frontmatter，
  // 这样在富文本模式中对元信息卡片的编辑不会被子序列化覆盖。
  const valueRef = useRef(value)
  valueRef.current = value
  const composeRichValue = useCallback((body: string) => splitMarkdownFrontmatterRaw(valueRef.current).frontmatter + body, [])
  const handleRichFrontmatterChange = useCallback(
    (nextFrontmatter: string) => {
      setValue(nextFrontmatter + splitMarkdownFrontmatterRaw(valueRef.current).body)
    },
    [setValue],
  )

  const flushRichEditor = useCallback(() => {
    if (mode !== 'rich' || !flushRichEditorRef.current) return
    const markdown = flushRichEditorRef.current()
    if (markdown != null) setValue(composeRichValue(markdown))
  }, [composeRichValue, mode, setValue])

  const availableModes = useMemo<readonly FilePreviewDisplayMode[]>(() => {
    if (!active) return []
    if (active.kind === 'markdown') return ['rich', 'source', 'preview', 'split']
    if (active.kind === 'csv' || active.kind === 'html') return ['preview', 'edit']
    if (active.kind === 'text') return ['edit']
    return ['preview']
  }, [active])

  useEffect(() => {
    void loadHistory()
  }, [loadHistory])

  useEffect(() => {
    const media = window.matchMedia(BROWSER_PANEL_DOCK_MIN_VIEWPORT_QUERY)
    const handleChange = (event: MediaQueryListEvent) => setIsNarrowViewport(event.matches)
    media.addEventListener('change', handleChange)
    return () => media.removeEventListener('change', handleChange)
  }, [])

  // 侧栏重新展开或窄视口抽屉打开时折叠轨消失，卡片必须跟着收起，避免悬浮在抽屉/侧栏之上。
  useEffect(() => {
    if (!sidebarCollapsed || drawerOpen) setHistoryCardAnchor(null)
  }, [drawerOpen, sidebarCollapsed])

  useEffect(() => {
    if (restoredHistoryRef.current || active || loading || history.length === 0) return
    restoredHistoryRef.current = true
    void openFile(history[0].path)
  }, [active, history, loading, openFile])

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty || discardingRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isDirty])

  const runWithDirtyConfirmation = useCallback(
    (action: () => void) => {
      if (!isDirty) action()
      else setPendingAction(() => action)
    },
    [isDirty],
  )

  const requestOpen = useCallback((filePath: string, options?: { refreshHistory?: boolean }) => runWithDirtyConfirmation(() => void openFile(filePath, options)), [openFile, runWithDirtyConfirmation])

  // 折叠轨条目 toggle 悬浮卡（锚点就是条目按钮本身），与 Code 页文件树卡一致。
  const handleToggleHistoryCard = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const trigger = event.currentTarget
    setHistoryCardAnchor((prev) => (prev ? null : trigger))
  }, [])
  const handleExpandHistorySidebar = useCallback(() => {
    setHistoryCardAnchor(null)
    setDrawerOpen(false)
    setSidebarCollapsed(false)
  }, [])
  // 长按折叠按钮拖拽调宽：拖拽期间直接写 DOM 宽度，松手后由公共层统一钳制并持久化（同 Code 页）。
  const handleStartSidebarResize = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      startSidebarResize(event, {
        measure: () => sidebarRef.current?.getBoundingClientRect().width ?? FILE_PREVIEW_SIDEBAR_DEFAULT_WIDTH,
        apply: (width) => {
          if (sidebarRef.current) sidebarRef.current.style.width = `${width}px`
        },
      })
    },
    [startSidebarResize],
  )
  const handleSelectHistoryItem = useCallback(
    (filePath: string) => {
      setHistoryCardAnchor(null)
      requestOpen(filePath)
    },
    [requestOpen],
  )
  const historyCardAnchorRef = useMemo(() => ({ current: historyCardAnchor }), [historyCardAnchor])

  useEffect(() => {
    void window.electronAPI.consumePendingFilePreviewOpen().then((request) => {
      if (request) requestOpen(request.path, { refreshHistory: true })
    })
    // 事件已在本页处理，顺手清掉主进程的待处理路径：
    // 拖拽/关联打开走的是「先写 pending 再推事件」，页面已挂载时若不清，下次进入预览页会重复打开旧请求。
    return window.electronAPI.onFilePreviewOpenRequested((request) => {
      requestOpen(request.path, { refreshHistory: true })
      void window.electronAPI.consumePendingFilePreviewOpen()
    })
  }, [requestOpen])

  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'f' && !event.shiftKey) {
        // Monaco 自带查找会自行阻止默认行为，这里不重复接管。
        if (event.defaultPrevented || findTarget === 'none') return
        event.preventDefault()
        openFind()
        return
      }
      if (key !== 's') return
      event.preventDefault()
      if (active && canEdit && isDirty && !saving) {
        flushRichEditor()
        void save()
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [active, canEdit, findTarget, flushRichEditor, isDirty, openFind, save, saving])

  const handleBack = useCallback(() => {
    if (window.location.hash === '#file-preview') {
      runWithDirtyConfirmation(() => {
        discardingRef.current = true
        void window.electronAPI.closeWindow()
      })
      return
    }
    goBack()
  }, [goBack, runWithDirtyConfirmation])

  const handleOpen = useCallback(async () => {
    const selected = await window.electronAPI.selectFilePreview()
    if (selected) runWithDirtyConfirmation(() => void openFile(selected, { refreshHistory: true }))
  }, [openFile, runWithDirtyConfirmation])

  const handleSave = useCallback(async () => {
    if (!active || !canEdit || saving) return
    flushRichEditor()
    await save()
  }, [active, canEdit, flushRichEditor, save, saving])

  const handleModeChange = useCallback(
    (nextMode: FilePreviewDisplayMode) => {
      if (mode === 'rich' && nextMode !== 'rich') flushRichEditor()
      if (nextMode === 'rich' && mode !== 'rich' && active) {
        const split = splitMarkdownFrontmatterRaw(value)
        setRichEditorSession((session) => {
          const sequence = (session?.sequence ?? 0) + 1
          return {
            key: `${active.path}:${active.mtimeMs}:${sequence}`,
            initialMarkdown: split.body,
            sequence,
          }
        })
      }
      setMode(nextMode)
    },
    [active, flushRichEditor, mode, setMode, value],
  )

  const handleRichContextMenu = useCallback((event: MouseEvent<HTMLDivElement>, editor: Editor, selectionContext: ReturnType<typeof getMarkdownDocumentSelectionContext>) => {
    event.preventDefault()
    setFormatMenu({ x: event.clientX, y: event.clientY, editor, selectionContext })
  }, [])

  const handleBinaryReload = useCallback(() => {
    binary.reload()
    setReloadNonce((nonce) => nonce + 1)
  }, [binary])

  const filteredHistory = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return normalized ? history.filter((item) => `${item.displayName} ${item.path}`.toLowerCase().includes(normalized)) : history
  }, [history, query])

  const activeExtLabel = useMemo(() => {
    const dot = displayName.lastIndexOf('.')
    const ext = dot > 0 ? displayName.slice(dot + 1) : displayName
    return ext.slice(0, 3).toUpperCase()
  }, [displayName])

  // 最近文件列表本体：展开侧栏与折叠态悬浮卡共用同一份内容，状态（搜索词/当前文件）天然同步。
  const historyListPanel = (
    <>
      <div className="markdown-document-sidebar-title-row">
        <span className="text-sm font-medium">{t('filePreview.recent')}</span>
        <button type="button" className="markdown-document-sidebar-clear" onClick={() => setClearConfirmOpen(true)}>
          {t('filePreview.clearHistory')}
        </button>
      </div>
      <div className="relative mt-3">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--color-muted-foreground)]" />
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('filePreview.search')} className="pl-9" />
      </div>
      <div className="mt-3 min-h-0 flex-1 overflow-auto">
        {filteredHistory.map((item) => (
          <div key={item.normalizedPath} className={active?.path === item.path ? 'markdown-document-history-item is-active group' : 'markdown-document-history-item group'}>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => handleSelectHistoryItem(item.path)}>
              <div className="truncate text-sm">{item.displayName}</div>
              <div className="truncate text-xs text-[color:var(--color-muted-foreground)]" title={item.path}>
                {item.path}
              </div>
              <div className={item.missing ? 'text-[10px] text-[color:var(--color-destructive)]' : 'text-[10px] text-[color:var(--color-muted-foreground)]'}>{item.missing ? t('filePreview.missing') : formatDateTime(item.lastOpenedAt)}</div>
            </button>
            <button
              type="button"
              className="opacity-0 transition-opacity group-hover:opacity-100"
              aria-label={t('filePreview.removeHistory')}
              title={t('filePreview.removeHistory')}
              onClick={(event) => {
                event.stopPropagation()
                setPendingRemovePath(item.path)
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </>
  )

  const renderContent = () => {
    if (!active) return null
    if (active.kind === 'docx')
      return (
        // 内容区是横向 flex：FileViewer 根节点按内容宽度收缩，需外层纵向 flex 撑满，自适应才会按整块宽度计算。
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <FileDocxViewer filePath={active.path} displayName={displayName} />
        </div>
      )
    if (active.kind === 'unsupported') {
      return (
        <div className="file-preview-state">
          <FileText className="h-8 w-8" strokeWidth={1.5} />
          <p className="text-sm text-[color:var(--color-foreground)]">{t('filePreview.unsupportedTitle')}</p>
          <p className="max-w-sm text-center text-xs leading-5">{t('filePreview.unsupportedHint')}</p>
          <Button size="sm" variant="outline" className="mt-1 gap-1.5 rounded-full" onClick={() => void window.electronAPI.openFilePreviewInSystem(active.path)}>
            <ExternalLink className="h-3.5 w-3.5" />
            {t('filePreview.openInSystem')}
          </Button>
        </div>
      )
    }
    if (active.kind === 'image') return <FilePreviewImageSurface binary={binary} displayName={displayName} />
    if (active.kind === 'pdf') return <FilePreviewPdfSurface binary={binary} displayName={displayName} reloadKey={reloadNonce} />
    if (active.kind === 'video' || active.kind === 'audio') return <FilePreviewMediaSurface binary={binary} kind={active.kind} reloadKey={reloadNonce} />
    if (active.kind === 'text') return <FilePreviewCodeSurface ref={codeSurfaceRef} active={active} value={value} onChange={setValue} onSave={() => void handleSave()} />
    if (active.kind === 'csv') {
      return mode === 'edit' ? (
        <FilePreviewCodeSurface ref={codeSurfaceRef} active={active} value={value} onChange={setValue} onSave={() => void handleSave()} />
      ) : (
        <div ref={csvFindRootRef} className="contents">
          <FilePreviewCsvSurface source={value} path={active.path} />
        </div>
      )
    }
    if (active.kind === 'html') {
      return mode === 'edit' ? <FilePreviewCodeSurface ref={codeSurfaceRef} active={active} value={value} onChange={setValue} onSave={() => void handleSave()} /> : <FilePreviewHtmlSurface html={value} reloadKey={reloadNonce} />
    }
    if (mode === 'rich') {
      return (
        <div ref={richFindRootRef} className="contents">
          <Suspense fallback={<div className="flex h-full min-w-0 flex-1 items-center justify-center text-sm text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>}>
            <MarkdownDocumentRichEditorLazy
              key={richSession?.key ?? `${active.path}:${active.mtimeMs}`}
              initialMarkdown={richSession?.initialMarkdown ?? ''}
              documentPath={active.path}
              metaSlot={<MarkdownFrontmatterMetaEditor frontmatter={splitMarkdownFrontmatterRaw(value).frontmatter} onChange={handleRichFrontmatterChange} className="markdown-document-rich-meta" />}
              onEditorChange={(editor) => {
                richEditorRef.current = editor
                if (!editor) setFormatMenu(null)
              }}
              onMarkdownChange={(markdown) => setValue(composeRichValue(markdown))}
              onContextMenu={handleRichContextMenu}
              onDocumentProfileChange={() => undefined}
              onFlushReady={(flush) => {
                flushRichEditorRef.current = flush
              }}
            />
          </Suspense>
        </div>
      )
    }
    if (mode === 'source') {
      return <MarkdownDocumentSourceEditor editorRef={editorRef} value={value} onChange={(nextValue) => setValue(nextValue)} onScroll={handleEditorScroll} className="markdown-document-editor" />
    }
    if (mode === 'split') {
      return (
        <>
          <MarkdownDocumentSourceEditor editorRef={editorRef} value={value} onChange={(nextValue) => setValue(nextValue)} onScroll={handleEditorScroll} className="markdown-document-editor is-split" />
          <MarkdownDocumentReadOnlyPreview content={value} activePath={active.path} previewRootRef={previewRef} onOpenPath={(path) => requestOpen(path)} className="is-split" fontSize={markdownPreviewFontSize} sideGap={markdownPreviewSideGap} />
        </>
      )
    }
    if (mode === 'edit') {
      return <FilePreviewCodeSurface ref={codeSurfaceRef} active={active} value={value} onChange={setValue} onSave={() => void handleSave()} />
    }
    return <MarkdownDocumentReadOnlyPreview content={value} activePath={active.path} previewRootRef={previewRef} onOpenPath={(path) => requestOpen(path)} fontSize={markdownPreviewFontSize} sideGap={markdownPreviewSideGap} />
  }

  const showPreviewFontSize = active?.kind === 'markdown' && (mode === 'preview' || mode === 'split')

  return (
    <div ref={pageRootRef} className={isFlushLayout ? 'markdown-document-workspace project-flush is-flush' : 'markdown-document-workspace'}>
      <AppRouteHeader
        title={t('filePreview.title')}
        icon={
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[8px] bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]">
            <FileSearch className="h-3.5 w-3.5" strokeWidth={1.8} />
          </span>
        }
        onBack={handleBack}
        cardLabel={t('common.pageActions')}
        titleBadge={isDirty ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--color-primary)]" title={t('filePreview.unsaved')} aria-label={t('filePreview.unsaved')} /> : null}
        renderCard={() => ({
          center:
            availableModes.length > 1 ? (
              <div className="quiet-control flex items-center gap-1 rounded-full border border-[color:var(--color-border)] p-1" role="tablist" aria-label={t('filePreview.displayMode')}>
                {availableModes.map((item) => (
                  <button key={item} type="button" role="tab" aria-selected={mode === item} className={mode === item ? 'markdown-document-mode is-active' : 'markdown-document-mode'} onClick={() => handleModeChange(item)}>
                    {modeLabel(item, active?.kind ?? '', t)}
                  </button>
                ))}
              </div>
            ) : null,
          end: (
            <div className="flex items-center gap-1.5">
              {showPreviewFontSize && <MarkdownPreviewFontSizeControl className="markdown-preview-font-size-control--lg" value={markdownPreviewFontSize} onChange={setMarkdownPreviewFontSize} />}
              {showPreviewFontSize && <MarkdownPreviewSideGapControl className="markdown-preview-number-control--lg" value={markdownPreviewSideGap} onChange={setMarkdownPreviewSideGap} />}
              <Button size="sm" className="h-8 gap-1.5 rounded-full px-3 text-xs" onClick={() => void handleOpen()} title={t('filePreview.open')} aria-label={t('filePreview.open')}>
                <FolderOpen className="h-3.5 w-3.5" />
                <span className="app-route-card__label">{t('filePreview.open')}</span>
              </Button>
              <button type="button" className="markdown-document-drawer-toggle h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)]" onClick={() => setDrawerOpen((open) => !open)} aria-label={t('filePreview.drawerOpen')} title={t('filePreview.drawerOpen')}>
                <Menu className="h-3.5 w-3.5" />
              </button>
              <Button size="sm" className="h-8 gap-1.5 rounded-full px-3 text-xs" disabled={!active || !canEdit || !isDirty || saving} onClick={() => void handleSave()} title={t('common.save')} aria-label={t('common.save')}>
                <Save className="h-3.5 w-3.5" />
                <span className="app-route-card__label">{saving ? t('common.saving') : t('common.save')}</span>
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 rounded-full px-3 text-xs"
                disabled={!active}
                onClick={() => {
                  if (active) void window.electronAPI.openFilePreviewInSystem(active.path)
                }}
                title={t('filePreview.openInSystem')}
                aria-label={t('filePreview.openInSystem')}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
              <button
                type="button"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-50"
                disabled={!active || saving}
                onClick={() => setPendingRemovePath(active?.path ?? null)}
                title={t('filePreview.removeHistory')}
                aria-label={t('filePreview.removeHistory')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ),
        })}
      />
      {active ? (
        <AppHeaderPortal slot="meta">
          <span className="window-titlebar__meta-file" title={active.path}>
            {active.path}
          </span>
        </AppHeaderPortal>
      ) : null}
      <div className="markdown-document-body">
        {!sidebarCollapsed || drawerOpen ? (
          <aside ref={sidebarRef} className={`markdown-document-sidebar surface-card${drawerOpen ? ' is-open' : ''}${isFlushLayout ? ' project-flush-side' : ''}`} style={drawerOpen || sidebarWidth === null ? undefined : { width: sidebarWidth }}>
            {historyListPanel}
            {isFlushLayout && !drawerOpen ? (
              <div className="absolute inset-y-0 right-0 z-20 flex">
                <SidebarEdgeDivider isResizing={isSidebarResizing} onToggleCollapsed={() => setSidebarCollapsed(true)} onStartResize={handleStartSidebarResize} />
              </div>
            ) : (
              <SidebarRailButton
                side="left"
                collapsed={false}
                onClick={() => {
                  setDrawerOpen(false)
                  setSidebarCollapsed(true)
                }}
                onLongPress={drawerOpen ? undefined : handleStartSidebarResize}
                longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                resizing={isSidebarResizing}
                className="absolute -right-5 top-1/2 z-20 -translate-y-1/2"
                ariaLabel={t('filePreview.collapseSidebar')}
              />
            )}
          </aside>
        ) : (
          <CollapsedSidebarRail className={isFlushLayout ? 'w-10 shrink-0' : 'w-10 shrink-0 -ml-[clamp(16px,_3vw,_32px)] max-[760px]:-ml-3'} expandLabel={t('filePreview.expandSidebar')} onExpand={handleExpandHistorySidebar}>
            <SidebarRailItem label={t('filePreview.recent')} active={historyCardAnchor !== null} onClick={handleToggleHistoryCard}>
              <History className="h-3.5 w-3.5" strokeWidth={1.8} />
            </SidebarRailItem>
            {active ? (
              <SidebarRailItem label={displayName} className={isDirty ? 'text-[color:var(--color-warning)]' : undefined} onClick={handleToggleHistoryCard}>
                {activeExtLabel}
              </SidebarRailItem>
            ) : null}
          </CollapsedSidebarRail>
        )}
        <main ref={contentAreaRef} className={isFlushLayout ? 'markdown-document-main surface-card project-flush-main' : 'markdown-document-main surface-card'}>
          {active ? (
            <div className="markdown-document-meta">
              <span className="truncate">{active.path}</span>
              <div className="flex shrink-0 items-center gap-3">
                <span className={isDirty ? 'text-[color:var(--color-primary)]' : ''}>{isDirty ? t('filePreview.unsaved') : t('filePreview.saved')}</span>
                {canEdit ? (
                  <button type="button" className={`file-preview-copy-button${copyState === 'copied' ? ' is-copied' : ''}`} onClick={() => void handleCopyContent()} title={t('filePreview.copyContent')} aria-label={t('filePreview.copyContent')}>
                    {copyState === 'copied' ? <span key={`sheen-${copyRun}`} className="file-preview-copy-button__sheen" aria-hidden="true" /> : null}
                    {copyState === 'copied' ? <span key={`ripple-${copyRun}`} className="file-preview-copy-button__ripple" aria-hidden="true" /> : null}
                    <span key={`icon-${copyRun}`} className="file-preview-copy-button__icon" aria-hidden="true">
                      <Copy className="file-preview-copy-button__icon-copy" />
                      <Check className="file-preview-copy-button__icon-check" />
                    </span>
                    <span className="file-preview-copy-button__label">
                      <span className="file-preview-copy-button__label-idle">{t('filePreview.copyContent')}</span>
                      <span className="file-preview-copy-button__label-copied">{t('common.copied')}</span>
                    </span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {compatibility?.level === 'normalized' ? <div className="markdown-document-note">{t('markdownDocument.normalizedNotice')}</div> : null}
          {complexity && complexity.level !== 'normal' ? <div className="markdown-document-note">{complexity.level === 'source-first' ? t('markdownDocument.sourceFirstNotice') : t('markdownDocument.reducedNotice')}</div> : null}
          {error ? (
            <div className="markdown-document-error">
              {conflict ? t('filePreview.conflict') : error}
              {conflict ? (
                <Button size="sm" variant="outline" className="ml-3" onClick={() => runWithDirtyConfirmation(() => void reload())}>
                  {t('filePreview.reload')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {!active && !loading ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <FileText className="h-10 w-10 text-[color:var(--color-muted-foreground)]" />
              <p className="max-w-md text-sm text-[color:var(--color-muted-foreground)]">{t('filePreview.empty')}</p>
              <Button onClick={() => void handleOpen()}>{t('filePreview.open')}</Button>
            </div>
          ) : null}
          {loading ? <div className="flex h-full items-center justify-center text-sm text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div> : null}
          {active && !loading ? (
            <div className="markdown-document-content">
              {findVisible && (findTarget === 'dom' || findTarget === 'textarea') ? (
                <FilePreviewFindBar inputRef={findInputRef} query={findQuery} matchCount={findMatchCount} activeIndex={activeFindMatchIndex} onQueryChange={setFindQuery} onNext={goToNextFindMatch} onPrevious={goToPreviousFindMatch} onClose={closeFind} />
              ) : null}
              {renderContent()}
              {active.kind === 'pdf' || active.kind === 'video' || active.kind === 'audio' || active.kind === 'image' ? (
                <button type="button" className="markdown-document-sidebar-rail file-preview-reload-rail" onClick={handleBinaryReload} aria-label={t('filePreview.reload')} title={t('filePreview.reload')}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ) : null}
        </main>
        {browserPanelDocked ? <div ref={browserPanelDockSlotRef} className="browser-panel-dock-slot is-flex-track" style={{ width: browserPanelDockWidth }} aria-hidden="true" /> : null}
      </div>
      {sidebarCollapsed && !drawerOpen && historyCardAnchor ? (
        <ToolbarPopover open onClose={() => setHistoryCardAnchor(null)} anchorRef={historyCardAnchorRef} width={320} maxHeight={430} placement="right-top">
          <div className="flex min-h-0 flex-col px-3 pb-2.5 pt-3" style={{ height: 352 }}>
            {historyListPanel}
          </div>
        </ToolbarPopover>
      ) : null}
      {formatMenu ? <MarkdownFormatCascader x={formatMenu.x} y={formatMenu.y} editor={formatMenu.editor} selectionContext={formatMenu.selectionContext} onClose={() => setFormatMenu(null)} /> : null}
      <ConfirmDialog
        open={Boolean(pendingAction)}
        onClose={() => setPendingAction(null)}
        onConfirm={() => {
          const action = pendingAction
          setPendingAction(null)
          action?.()
        }}
        ariaLabel={t('filePreview.unsavedConfirmTitle')}
        title={t('filePreview.unsavedConfirmTitle')}
        description={t('filePreview.unsavedConfirm')}
        confirmLabel={t('filePreview.discard')}
      />
      <ConfirmDialog
        open={Boolean(pendingRemovePath)}
        onClose={() => setPendingRemovePath(null)}
        onConfirm={() => {
          const path = pendingRemovePath
          setPendingRemovePath(null)
          if (path) void removeHistory(path)
        }}
        ariaLabel={t('filePreview.removeHistoryConfirmTitle')}
        title={t('filePreview.removeHistoryConfirmTitle')}
        description={t('filePreview.removeHistoryConfirm')}
        confirmLabel={t('filePreview.removeHistory')}
        confirmVariant="destructive"
      />
      <ConfirmDialog
        open={clearConfirmOpen}
        onClose={() => setClearConfirmOpen(false)}
        onConfirm={() => {
          setClearConfirmOpen(false)
          void clearHistory()
        }}
        ariaLabel={t('filePreview.recent')}
        title={t('filePreview.recent')}
        description={t('filePreview.clearHistoryConfirm')}
        confirmLabel={t('filePreview.clearHistory')}
      />
    </div>
  )
}
