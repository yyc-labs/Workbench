import { AlertTriangle, ChevronLeft, FileCode2, Files, FileText, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useParams } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { buildLineAnchor, buildRefKey } from '../../shared/codeSnapshot/objectKey'
import type { TranscriptReference, TranscriptShareBindingMode, TranscriptShareEntry, TranscriptShareHost, TranscriptViewerMode } from '../../shared/types'
import { useBrowserPanelDockSlot } from '../components/browser-panel/useBrowserPanelDockSlot'
import { CardContextMenu } from '../components/CardContextMenu'
import { getContentCaptureLabel } from '../components/ContentCaptureButton'
import { ModalShell } from '../components/ModalShell'
import { ProjectHeaderActions } from '../components/ProjectHeaderActions'
import { ProjectMetaDialog } from '../components/ProjectMetaDialog'
import { CollapsedSidebarCard } from '../components/project-sidebar/CollapsedSidebarCard'
import { CollapsedSidebarRail, SidebarRailItem } from '../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../components/project-sidebar/SidebarEdgeDivider'
import { SidebarRailButton } from '../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../components/project-sidebar/useProjectSidebar'
import { RunTasksDialog } from '../components/run-tasks/RunTasksDialog'
import { useComponentGapFlush } from '../hooks/useComponentGapFlush'
import { useProjectContextMenuProps } from '../hooks/useProjectContextMenuProps'
import { useScrollableContentCapture } from '../hooks/useScrollableContentCapture'
import { formatStructuredBlockKind as formatStructuredBlockKindLabel, formatTranscriptSourceType, useI18n, useLocale } from '../i18n'
import { buildProjectFileRefHref, inlineProjectFileLinkTokens, parseProjectFileRefHref, useVerifiedInlineFileLinks } from '../lib/markdownProjectFileLink'
import { projectDisplayName } from '../lib/projectDisplay'
import { useAppStore } from '../stores/appStore'
import { createMarkdownComponents, formatCodeLanguageLabel, type MarkdownStructuredBlockClickPayload, shouldDisableMarkdownSyntaxHighlight } from './code/code.markdown'
import type { CodeWorkspaceNavigationState } from './code/code.navigation'
import { DetailDocumentationCard } from './detail/DetailDocumentationCard'
import { useProjectDocLinks } from './detail/useProjectDocLinks'
import { ManualTranscriptImportModal } from './transcript/ManualTranscriptImportModal'
import { TranscriptListSidebar, TranscriptMainContent, TranscriptPageHeader } from './transcript/TranscriptPageSections'
import { type TranscriptCodePreviewState, TranscriptPreviewModals, type TranscriptStructuredPreviewState } from './transcript/TranscriptPreviewModals'
import { TranscriptReferencePanel } from './transcript/TranscriptReferencePanel'
import { TranscriptShareModal } from './transcript/TranscriptShareModal'
import { normalizeTranscriptDisplayMarkdown, shouldSkipProjectPageContextMenu, sliceMarkdownLines } from './transcript/transcriptPage.utils'
import { buildTranscriptShareSnapshot } from './transcript/transcriptShareSnapshot'
import { useTranscriptPageChromeState } from './transcript/useTranscriptPageChromeState'

/** 转录列表侧栏默认宽度（px），与栅格 CSS 280px 保持一致。 */
const TRANSCRIPT_LIST_DEFAULT_WIDTH = 280
/** 代码查看（引用）第三列默认宽度（px）。 */
const TRANSCRIPT_REFERENCE_DEFAULT_WIDTH = 520
/** 折叠轨浮层卡片的宽度（px）：比第三列略宽，卡片里仍然看完整的代码上下文。 */
const TRANSCRIPT_REFERENCE_CARD_WIDTH = 560
// 浏览器面板停靠阈值与页面自身双栏布局一致（min-[1080px]）：更窄时放不下三列，面板退回悬浮。
const BROWSER_PANEL_DOCK_VIEWPORT_QUERY = '(min-width: 1080px)'
/** 反引号里整段就是一个路径的行内代码也转成内联引用（与 AI 对话正文同一套规则）。 */
const INLINE_CODE_LINK_OPTIONS = { includeInlineCode: true }

function filterPreferredShareHosts(hosts: TranscriptShareHost[]): TranscriptShareHost[] {
  const preferred = hosts.filter((item) => item.host.startsWith('192.'))
  return preferred.length > 0 ? preferred : hosts
}

/**
 * Wait for React to commit a state-driven re-render and for the browser to paint
 * it. Two rAFs straddle a commit + paint; the trailing timeout gives async
 * renderers (SyntaxHighlighter) a beat to flush their inline styles into the DOM.
 */
function waitForRenderSettle(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.setTimeout(resolve, 32)
      })
    })
  })
}

export function TranscriptPage() {
  const locale = useLocale()
  const { t, formatDateTime } = useI18n()
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const project = useAppStore((s) => {
    const found = s.projects.find((item) => item.id === projectId)
    if (!found) return undefined
    return {
      id: found.id,
      path: found.path,
      name: found.name,
      customName: found.customName,
      type: found.type,
      customType: found.customType,
      command: found.command,
      customCommand: found.customCommand,
      runWorkingDirectory: found.runWorkingDirectory,
      runStartupMode: found.runStartupMode,
      packageManager: found.packageManager,
      pinned: found.pinned,
      cli: found.cli,
      aiRuntimeProfileId: found.aiRuntimeProfileId,
      docLinks: found.docLinks,
      sharedDocLinkGroupIds: found.sharedDocLinkGroupIds,
      folderId: found.folderId,
      tagIds: found.tagIds,
      codeSession: found.codeSession,
    }
  }, shallow)
  const folders = useAppStore((s) => s.folders)
  const tags = useAppStore((s) => s.tags)
  const processStatus = useAppStore((s) => (projectId ? (s.processes[projectId]?.status ?? 'stopped') : 'stopped'))
  const processUrls = useAppStore((s) => (projectId ? (s.processUrls[projectId] ?? []) : []))
  const runTaskStates = useAppStore((s) => (projectId ? s.runTaskStates[projectId] : undefined))
  const runTaskConfig = useAppStore((s) => (projectId ? s.runTaskConfigs[projectId] : undefined))
  const loadRunTaskConfig = useAppStore((s) => s.loadRunTaskConfig)

  const { summaries, activeTranscriptId, listStatus, terminalOutput } = useAppStore((s) => {
    if (!projectId) {
      return {
        summaries: [],
        activeTranscriptId: undefined,
        listStatus: 'idle' as const,
        terminalOutput: '',
      }
    }
    return {
      summaries: s.transcriptSummariesByProjectId[projectId] ?? [],
      activeTranscriptId: s.activeTranscriptIdByProjectId[projectId],
      listStatus: s.transcriptListStatusByProjectId[projectId] ?? 'idle',
      terminalOutput: s.terminalOutputs[projectId] ?? '',
    }
  }, shallow)
  const loadProjectTranscripts = useAppStore((s) => s.loadProjectTranscripts)
  const rescanTranscriptFiles = useAppStore((s) => s.rescanTranscriptFiles)
  const openTranscript = useAppStore((s) => s.openTranscript)
  const importCurrentProcessOutputTranscript = useAppStore((s) => s.importCurrentProcessOutputTranscript)
  const setTranscriptMode = useAppStore((s) => s.setTranscriptMode)
  const openTranscriptReference = useAppStore((s) => s.openTranscriptReference)
  const closeTranscriptReference = useAppStore((s) => s.closeTranscriptReference)
  const removeTranscriptSession = useAppStore((s) => s.removeTranscriptSession)
  const setProjectCodeOpen = useAppStore((s) => s.setProjectCodeOpen)
  const updateProjectMeta = useAppStore((s) => s.updateProjectMeta)
  const docLinkState = useProjectDocLinks({ project })
  const {
    docLinks,
    linkSettingsOpen,
    setLinkSettingsOpen,
    docTitleInput,
    setDocTitleInput,
    docUrlInput,
    setDocUrlInput,
    docTagInput,
    setDocTagInput,
    docLinkTagOptions: docLinkTagOptionsFromHook,
    docNoteInput,
    setDocNoteInput,
    docAccountInput,
    setDocAccountInput,
    docSecretInput,
    setDocSecretInput,
    docError,
    setDocError,
    handleAddDocLink,
    handleAddDocTag,
    handleRenameDocTag,
    handleRemoveDocTag,
    handleUpdateDocLink,
    handleSetDefaultDocLink,
    handleReorderDocLinks,
    handleRemoveDocLink,
    handleCopyDocLinkAccount,
    handleCopyDocLinkSecret,
    handleGetDocLinkSecret,
    handleOpenDocLink,
  } = docLinkState
  const [isImporting, setIsImporting] = useState(false)
  const [isImportingManual, setIsImportingManual] = useState(false)
  const [manualImportOpen, setManualImportOpen] = useState(false)
  const [deletingTranscriptId, setDeletingTranscriptId] = useState<string | null>(null)
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<{ id: string; title: string } | null>(null)
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [metaDialogOpen, setMetaDialogOpen] = useState(false)
  const [runTasksOpen, setRunTasksOpen] = useState(false)
  const { cardContextMenuProps, openRuntimeTerminal } = useProjectContextMenuProps(project)
  // Stable callback so memoized RunTasksDialog doesn't re-render with the page.
  const closeRunTasksDialog = useCallback(() => setRunTasksOpen(false), [])
  const { effectiveTheme, isNarrowViewport } = useTranscriptPageChromeState()
  const [canDockBrowserPanel, setCanDockBrowserPanel] = useState(() => window.matchMedia(BROWSER_PANEL_DOCK_VIEWPORT_QUERY).matches)
  // 内置浏览器面板（Ctrl+B）：面板本体挂在 App 壳层，本页只提供右侧第三列槽位。
  const { docked: browserPanelDocked, dockWidth: browserPanelDockWidth, slotRef: browserPanelDockSlotRef } = useBrowserPanelDockSlot({ enabled: canDockBrowserPanel })
  const { collapsed: isTranscriptListCollapsed, setCollapsed: setIsTranscriptListCollapsed, width: transcriptListWidth, isResizing: isTranscriptListResizing, railWidth, startResize } = useProjectSidebar({ pane: 'transcript', defaultWidth: TRANSCRIPT_LIST_DEFAULT_WIDTH, minWidth: 220, maxWidth: 520, minRestWidth: 420 })
  const isFlushLayout = useComponentGapFlush()
  // 代码查看列：与左栏同源的折叠/拖宽能力，未持久化时默认 520px。
  const {
    collapsed: isReferenceColumnCollapsed,
    setCollapsed: setIsReferenceColumnCollapsed,
    resolvedWidth: referenceColumnResolvedWidth,
    isResizing: isReferenceColumnResizing,
    startResize: startReferenceResize,
  } = useProjectSidebar({
    pane: 'transcript-reference',
    side: 'right',
    defaultWidth: TRANSCRIPT_REFERENCE_DEFAULT_WIDTH,
    minWidth: 360,
    maxWidth: 920,
    minRestWidth: 460,
  })
  // 折叠轨卡片锚点：卡片按触发按钮的视口矩形定位（与 code 页文件树卡同款）。
  const [listCardAnchor, setListCardAnchor] = useState<HTMLElement | null>(null)
  const [referenceCardAnchor, setReferenceCardAnchor] = useState<HTMLElement | null>(null)
  const [structuredPreview, setStructuredPreview] = useState<TranscriptStructuredPreviewState | null>(null)
  const [codePreview, setCodePreview] = useState<TranscriptCodePreviewState | null>(null)
  const [editorValue, setEditorValue] = useState('')
  const [isSavingTranscript, setIsSavingTranscript] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [shareModalOpen, setShareModalOpen] = useState(false)
  const [shareEntries, setShareEntries] = useState<TranscriptShareEntry[]>([])
  const [shareHosts, setShareHosts] = useState<TranscriptShareHost[]>([])
  const [sharePort, setSharePort] = useState<number>(17374)
  const [shareBindingMode, setShareBindingMode] = useState<TranscriptShareBindingMode>('lan')
  const [isGeneratingShare, setIsGeneratingShare] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  const previewScrollRef = useRef<HTMLDivElement | null>(null)
  const previewScrollPositionRef = useRef({ top: 0, left: 0 })
  const transcriptGridRef = useRef<HTMLDivElement | null>(null)
  const structuredPreviewCapture = useScrollableContentCapture()
  const codePreviewCapture = useScrollableContentCapture()

  const resolvedActiveTranscriptId = activeTranscriptId ?? summaries[0]?.id
  const session = useAppStore((s) => (resolvedActiveTranscriptId ? s.transcriptSessions[resolvedActiveTranscriptId] : undefined))
  const storedMode = useAppStore((s) => (resolvedActiveTranscriptId ? s.transcriptModeBySessionId[resolvedActiveTranscriptId] : undefined))
  const activeReferenceId = useAppStore((s) => (resolvedActiveTranscriptId ? s.activeTranscriptReferenceIdBySessionId[resolvedActiveTranscriptId] : undefined))

  useEffect(() => {
    if (!projectId) return
    void rescanTranscriptFiles(projectId)
    void loadProjectTranscripts(projectId)
  }, [loadProjectTranscripts, rescanTranscriptFiles, projectId])

  useEffect(() => {
    const media = window.matchMedia(BROWSER_PANEL_DOCK_VIEWPORT_QUERY)
    const syncViewport = () => setCanDockBrowserPanel(media.matches)
    syncViewport()
    media.addEventListener('change', syncViewport)
    return () => media.removeEventListener('change', syncViewport)
  }, [])

  useEffect(() => {
    // Lazily discover the project's run task config so primaryUrl ordering works.
    if (projectId && runTaskConfig === undefined && project?.path) {
      void loadRunTaskConfig(projectId, project.path)
    }
  }, [projectId, runTaskConfig, project?.path, loadRunTaskConfig])

  useEffect(() => {
    if (!projectId || !resolvedActiveTranscriptId) return
    void openTranscript({ projectId, transcriptId: resolvedActiveTranscriptId })
  }, [openTranscript, projectId, resolvedActiveTranscriptId])

  const effectiveMode: TranscriptViewerMode = useMemo(() => {
    const preferred = storedMode ?? 'preview'
    return preferred === 'split' && isNarrowViewport ? 'preview' : preferred
  }, [isNarrowViewport, storedMode])

  const activeReference = useMemo(() => {
    if (!session || !activeReferenceId) return null
    return session.references.find((item) => item.id === activeReferenceId) ?? null
  }, [activeReferenceId, session])
  // 渲染层内联引用（句中 path:line / 标准链接）合成的引用对象，与整行 transcript-ref 引用互不干扰。
  const [inlineReference, setInlineReference] = useState<TranscriptReference | null>(null)
  const isDevRunning = processStatus === 'running'
  const isDevStopping = processStatus === 'stopping'
  const hasActiveRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting' || item.state === 'ready' || item.state === 'running' || item.state === 'stopping'))
  const hasStartingRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting'))
  // Starting always goes through the run-task pipeline (legacy commands are
  // synthesized into a default task), so task activity counts as project activity.
  const isActive = isDevRunning || isDevStopping || hasActiveRunTasks
  // 就绪判据与 Detail 一致：旧式裸进程有 URL，或 run-task 已就绪且不再 ramping。
  const isDevReady = (isDevRunning && processUrls.length > 0) || (hasActiveRunTasks && !hasStartingRunTasks)

  const enableMarkdownSyntaxHighlight = useMemo(() => !shouldDisableMarkdownSyntaxHighlight(session?.markdownText ?? ''), [session?.markdownText])
  const displayMarkdownText = useMemo(() => normalizeTranscriptDisplayMarkdown(session?.markdownText ?? ''), [session?.markdownText])
  const verifiedInlineFileLinks = useVerifiedInlineFileLinks(project?.path ?? '', displayMarkdownText, INLINE_CODE_LINK_OPTIONS)
  // 句中 `path:line` 纯文本（含摄取时被拍平的存量引用）转成可点内联引用；替换只发生在行内，行数不变，结构化切片仍对齐。
  // 反引号里整段就是一个路径的也一并识别（与 AI 对话正文同一套 includeInlineCode 规则）。
  const previewMarkdownText = useMemo(() => inlineProjectFileLinkTokens(displayMarkdownText, verifiedInlineFileLinks, INLINE_CODE_LINK_OPTIONS), [displayMarkdownText, verifiedInlineFileLinks])
  const isDirty = session ? editorValue !== session.rawText : false
  const saveButtonDisabled = !session || effectiveMode === 'preview' || !isDirty || isSavingTranscript
  const structuredPreviewMarkdown = structuredPreview?.markdown ?? ''
  const structuredPreviewEnableSyntaxHighlight = useMemo(() => !shouldDisableMarkdownSyntaxHighlight(structuredPreviewMarkdown), [structuredPreviewMarkdown])

  const openInlineFileReference = useCallback(
    (relativePath: string, line?: number | null) => {
      if (!session || !project) return
      const previewScroller = previewScrollRef.current
      if (previewScroller) {
        previewScrollPositionRef.current = {
          top: previewScroller.scrollTop,
          left: previewScroller.scrollLeft,
        }
      }
      const href = buildProjectFileRefHref(relativePath, line ?? null)
      // 优先复用解析结果里的键（含同锚点重复序号），保证内联打开与快照记录指向同一条。
      const parsed = session.references.find((item) => item.href === href)
      // 再次点击同一条引用也要把收起过的代码查看列打开（与旧抽屉行为一致）。
      setIsReferenceColumnCollapsed(false)
      setInlineReference((current) =>
        current?.href === href
          ? current
          : {
              id: href,
              sessionId: session.id,
              relativePath,
              lineNumber: line ?? 1,
              label: `${relativePath}:${line ?? 1}`,
              rawText: relativePath,
              href,
              refKey: parsed?.refKey ?? buildRefKey({ sessionId: session.id, relativePath, lineAnchor: buildLineAnchor(line ?? 1), occurrence: 0 }),
              messageRange: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
            },
      )
    },
    [project, session, setIsReferenceColumnCollapsed],
  )

  useEffect(() => {
    setInlineReference(null)
  }, [resolvedActiveTranscriptId])

  const handleInternalLinkClick = useCallback(
    (href: string) => {
      if (!session) return
      const previewScroller = previewScrollRef.current
      if (previewScroller) {
        previewScrollPositionRef.current = {
          top: previewScroller.scrollTop,
          left: previewScroller.scrollLeft,
        }
      }
      const reference = session.references.find((item) => item.href === href)
      if (reference) {
        setIsReferenceColumnCollapsed(false)
        openTranscriptReference(session.id, reference.id)
        return
      }
      const inline = parseProjectFileRefHref(href)
      if (inline) openInlineFileReference(inline.relativePath, inline.line)
    },
    [openInlineFileReference, openTranscriptReference, session, setIsReferenceColumnCollapsed],
  )

  const openProjectLinksManager = useCallback(() => {
    setLinkSettingsOpen(true)
  }, [setLinkSettingsOpen])

  /** 当前在代码查看里展示的引用：整行引用优先，其次才是句中内联引用。 */
  const visibleReference = activeReference ?? inlineReference

  const closeReferenceView = useCallback(() => {
    setInlineReference(null)
    if (session) closeTranscriptReference(session.id)
  }, [closeTranscriptReference, session])

  const closeStructuredPreview = useCallback(() => {
    setStructuredPreview(null)
  }, [])

  const closeCodePreview = useCallback(() => {
    setCodePreview(null)
  }, [])

  const structuredPreviewCaptureLabel = getContentCaptureLabel(structuredPreviewCapture.status, t)
  const codePreviewCaptureLabel = getContentCaptureLabel(codePreviewCapture.status, t)

  const handleStructuredBlockClick = useCallback(
    (payload: MarkdownStructuredBlockClickPayload) => {
      const markdown = sliceMarkdownLines(previewMarkdownText, payload.startLine, payload.endLine)
      if (!markdown) return
      setStructuredPreview({
        ...payload,
        markdown,
      })
    },
    [previewMarkdownText],
  )

  const markdownComponents = useMemo(() => {
    if (!project) return {}
    return createMarkdownComponents({
      activeRelativePath: null,
      activeInternalHref: activeReference?.href ?? inlineReference?.href ?? null,
      enableMarkdownSyntaxHighlight,
      onCodeBlockExpand: (payload) => {
        setCodePreview(payload)
      },
      onInternalLinkClick: handleInternalLinkClick,
      onProjectFileLinkClick: (relativePath, _fallback, line) => openInlineFileReference(relativePath, line),
      onStructuredBlockClick: handleStructuredBlockClick,
      projectPath: project.path,
      themeMode: effectiveTheme,
    })
  }, [activeReference?.href, effectiveTheme, enableMarkdownSyntaxHighlight, handleInternalLinkClick, handleStructuredBlockClick, inlineReference?.href, openInlineFileReference, project])

  const structuredPreviewComponents = useMemo(() => {
    if (!project) return {}
    return createMarkdownComponents({
      activeRelativePath: null,
      activeInternalHref: null,
      enableMermaidInlineZoom: false,
      enableMarkdownSyntaxHighlight: structuredPreviewEnableSyntaxHighlight,
      lineOffset: structuredPreview ? structuredPreview.startLine - 1 : 0,
      onCodeBlockExpand: (payload) => {
        setCodePreview(payload)
      },
      onInternalLinkClick: (href) => {
        setStructuredPreview(null)
        handleInternalLinkClick(href)
      },
      onProjectFileLinkClick: (relativePath, _fallback, line) => {
        setStructuredPreview(null)
        openInlineFileReference(relativePath, line)
      },
      projectPath: project.path,
      themeMode: effectiveTheme,
    })
  }, [effectiveTheme, handleInternalLinkClick, openInlineFileReference, project, structuredPreview?.startLine, structuredPreviewEnableSyntaxHighlight])

  const handleImportCurrentOutput = useCallback(async () => {
    if (!projectId || isImporting) return
    setIsImporting(true)
    try {
      const imported = await importCurrentProcessOutputTranscript(
        projectId,
        `${formatTranscriptSourceType(locale, 'process-output')} · ${formatDateTime(Date.now(), {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })}`,
      )
      if (!imported) return
      await openTranscript({ projectId, transcriptId: imported.id, initialMode: 'preview' })
    } finally {
      setIsImporting(false)
    }
  }, [importCurrentProcessOutputTranscript, isImporting, openTranscript, projectId])

  const handleManualImport = useCallback(async ({ projectId: targetProjectId, rawText, title }: { projectId: string; rawText: string; title?: string }) => {
    setIsImportingManual(true)
    try {
      await window.electronAPI.importTranscriptViaGateway({
        projectId: targetProjectId,
        rawText,
        title,
        sourceType: 'manual-markdown',
        capturedAt: Date.now(),
      })
      return true
    } catch (error) {
      console.error('[TranscriptPage.handleManualImport] failed:', error)
      return false
    } finally {
      setIsImportingManual(false)
    }
  }, [])

  const handleSelectTranscript = useCallback(
    (transcriptId: string) => {
      if (!projectId) return
      void openTranscript({ projectId, transcriptId })
    },
    [openTranscript, projectId],
  )

  const handleSaveTranscript = useCallback(
    async (nextRawText = editorValue) => {
      const hasChanges = session ? nextRawText !== session.rawText : false
      if (!session || !hasChanges || isSavingTranscript) return
      setIsSavingTranscript(true)
      setSaveError(null)
      try {
        const updated = await window.electronAPI.updateTranscript({
          projectId: session.projectId,
          transcriptId: session.id,
          rawText: nextRawText,
          title: session.title,
        })
        useAppStore.getState().upsertTranscriptSession(updated, { activate: true })
        setEditorValue(updated.rawText)
      } catch (error) {
        console.error('[TranscriptPage.handleSaveTranscript] failed:', error)
        setSaveError(error instanceof Error ? error.message : t('transcript.saveFailed'))
      } finally {
        setIsSavingTranscript(false)
      }
    },
    [editorValue, isSavingTranscript, session, t],
  )

  const refreshShareEntries = useCallback(async () => {
    if (!session) return
    try {
      const result = await window.electronAPI.listTranscriptShares()
      setShareBindingMode(result.bindingMode)
      setShareHosts(filterPreferredShareHosts(result.hosts))
      setSharePort(result.port)
      setShareEntries(result.entries.filter((entry) => entry.transcriptId === session.id))
    } catch (error) {
      console.error('[TranscriptPage.refreshShareEntries] failed:', error)
    }
  }, [session])

  const handleOpenShareModal = useCallback(() => {
    setShareError(null)
    setShareModalOpen(true)
    void refreshShareEntries()
  }, [refreshShareEntries])

  const handleGenerateShare = useCallback(async () => {
    if (!session || isGeneratingShare) return
    const previewNode = previewScrollRef.current
    if (!previewNode) {
      setShareError(t('transcript.shareFailed'))
      return
    }
    setIsGeneratingShare(true)
    setShareError(null)
    try {
      // Let React commit the forced render, then give SyntaxHighlighter a frame to
      // apply its inline styles before we snapshot the DOM.
      await waitForRenderSettle()
      const snapshot = buildTranscriptShareSnapshot(previewNode, session.title, {
        copied: t('common.copied'),
        copyFailed: t('codeMarkdown.copyFailed'),
        transcriptRefDisabled: t('transcript.shareSnapshotTranscriptRefDisabled'),
      })
      const result = await window.electronAPI.startTranscriptShare({
        projectId: session.projectId,
        transcriptId: session.id,
        title: session.title,
        html: snapshot.html,
        images: snapshot.images,
      })
      setShareBindingMode(result.bindingMode)
      setShareHosts(filterPreferredShareHosts(result.hosts))
      setSharePort(result.port)
      setShareEntries((current) => [result.entry, ...current.filter((entry) => entry.token !== result.entry.token)])
    } catch (error) {
      console.error('[TranscriptPage.handleGenerateShare] failed:', error)
      setShareError(error instanceof Error ? error.message : t('transcript.shareFailed'))
    } finally {
      setIsGeneratingShare(false)
    }
  }, [isGeneratingShare, session, t])

  const handleRevokeShare = useCallback(
    async (token: string) => {
      try {
        const result = await window.electronAPI.stopTranscriptShare(token)
        setShareBindingMode(result.bindingMode)
        setShareHosts(filterPreferredShareHosts(result.hosts))
        setSharePort(result.port)
        const activeId = session?.id
        setShareEntries(result.entries.filter((entry) => !activeId || entry.transcriptId === activeId))
      } catch (error) {
        console.error('[TranscriptPage.handleRevokeShare] failed:', error)
      }
    },
    [session?.id],
  )

  const handleRevokeAllShares = useCallback(async () => {
    const tokens = shareEntries.map((entry) => entry.token)
    for (const token of tokens) {
      try {
        await window.electronAPI.stopTranscriptShare(token)
      } catch (error) {
        console.error('[TranscriptPage.handleRevokeAllShares] failed:', error)
      }
    }
    setShareEntries([])
  }, [shareEntries])

  const handleDeleteTranscript = useCallback(async () => {
    if (!projectId || deletingTranscriptId || !deleteConfirmTarget) return
    const { id, title: _title } = deleteConfirmTarget
    setDeletingTranscriptId(id)
    try {
      await removeTranscriptSession(projectId, id)
      setDeleteConfirmTarget((current) => (current?.id === id ? null : current))
    } finally {
      setDeletingTranscriptId((current) => (current === id ? null : current))
    }
  }, [deleteConfirmTarget, deletingTranscriptId, projectId, removeTranscriptSession])

  const handleRenameTranscript = useCallback(
    async ({ id, title }: { id: string; title: string }) => {
      if (!projectId) return
      try {
        const existing = await window.electronAPI.getTranscript(projectId, id)
        if (!existing) return
        const updated = await window.electronAPI.updateTranscript({
          projectId,
          transcriptId: id,
          rawText: existing.rawText,
          title,
        })
        useAppStore.getState().upsertTranscriptSession(updated, { activate: false })
      } catch (error) {
        console.error('[TranscriptPage.handleRenameTranscript] failed:', error)
      }
    },
    [projectId],
  )

  const handleOpenReferenceInCodeWorkspace = useCallback(
    async ({ relativePath, lineNumber, column }: { relativePath: string; lineNumber: number; column: number }) => {
      if (!projectId || !project) return

      const currentSession = project.codeSession
      const nextTabs = Array.from(new Set([...(currentSession?.tabs ?? []), relativePath].map((item) => item.trim()).filter(Boolean))).slice(-5)

      await setProjectCodeOpen(projectId, relativePath, {
        ...currentSession,
        tabs: nextTabs,
        activePath: relativePath,
        cursorPositions: {
          ...(currentSession?.cursorPositions ?? {}),
          [relativePath]: {
            lineNumber: Math.max(1, Math.floor(lineNumber)),
            column: Math.max(1, Math.floor(column)),
          },
        },
      })
      navigate(`/project/${projectId}/code`, {
        state: {
          revealTarget: {
            relativePath,
            lineNumber: Math.max(1, Math.floor(lineNumber)),
            column: Math.max(1, Math.floor(column)),
          },
        } satisfies CodeWorkspaceNavigationState,
      })
    },
    [navigate, project, projectId, setProjectCodeOpen],
  )

  useEffect(() => {
    setEditorValue(session?.rawText ?? '')
    setSaveError(null)
    setIsSavingTranscript(false)
  }, [session?.id, session?.rawText])

  useEffect(() => {
    if (!activeReference) return
    const previewScroller = previewScrollRef.current
    if (!previewScroller) return
    const { top, left } = previewScrollPositionRef.current
    const restoreId = window.requestAnimationFrame(() => {
      previewScroller.scrollTop = top
      previewScroller.scrollLeft = left
    })
    return () => {
      window.cancelAnimationFrame(restoreId)
    }
  }, [activeReference])

  /** 代码查看列只在能放下三列的宽视口参与布局；更窄时退回浮层面板（沿用抽屉的浮层手感）。 */
  const referenceColumnSupported = !isNarrowViewport && canDockBrowserPanel
  const referenceId = visibleReference?.id ?? null
  const previousReferenceIdRef = useRef<string | null>(null)

  // 新引用主动展开第三列：原行为是弹抽屉，用户收起过也不应该吞掉新打开的引用。
  useEffect(() => {
    if (!referenceId) {
      previousReferenceIdRef.current = null
      setReferenceCardAnchor(null)
      return
    }
    if (previousReferenceIdRef.current === referenceId) return
    previousReferenceIdRef.current = referenceId
    if (!referenceColumnSupported) return
    setIsReferenceColumnCollapsed(false)
    setReferenceCardAnchor(null)
  }, [referenceColumnSupported, referenceId, setIsReferenceColumnCollapsed])

  // 窄视口没有第三列，引用退回浮层面板：Esc 关闭。
  useEffect(() => {
    if (!referenceId || referenceColumnSupported) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeReferenceView()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [closeReferenceView, referenceColumnSupported, referenceId])

  if (!project || !projectId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <h2 className="text-lg font-semibold text-[color:var(--color-foreground)]">{t('transcript.projectNotFound')}</h2>
        <button className="inline-flex items-center gap-1.5 text-sm text-primary transition-colors hover:text-primary" onClick={() => navigate('/')}>
          <ChevronLeft className="h-4 w-4" strokeWidth={1.8} />
          {t('transcript.backToHome')}
        </button>
      </div>
    )
  }

  const hasTerminalOutput = terminalOutput.trim().length > 0
  const codePreviewLanguageLabel = codePreview ? formatCodeLanguageLabel(codePreview.language, t) : ''
  const transcriptCountLabel = t('transcript.savedSessions', { count: summaries.length })
  const showTranscriptListSidebar = isNarrowViewport || !isTranscriptListCollapsed
  const referenceColumnVisible = Boolean(visibleReference) && referenceColumnSupported && !isReferenceColumnCollapsed
  const referenceRailVisible = Boolean(visibleReference) && referenceColumnSupported && isReferenceColumnCollapsed
  // 第三/四列 track：代码查看与停靠浏览器面板都参与布局（拖拽列表宽度时也要一起写，否则面板被挤到第二行）。
  const referenceColumnTrack = referenceColumnVisible ? ` ${referenceColumnResolvedWidth}px` : referenceRailVisible ? ` ${railWidth}px` : ''
  const browserPanelTrack = browserPanelDocked ? ` ${browserPanelDockWidth}px` : ''
  const transcriptLayoutGridStyle = isNarrowViewport
    ? undefined
    : isTranscriptListCollapsed
      ? { gridTemplateColumns: `${railWidth}px minmax(0,1fr)${referenceColumnVisible ? referenceColumnTrack : ''}${browserPanelTrack}` }
      : transcriptListWidth
        ? { gridTemplateColumns: `${transcriptListWidth}px minmax(0,1fr)${referenceColumnVisible ? referenceColumnTrack : ''}${browserPanelTrack}` }
        : referenceColumnVisible || browserPanelDocked
          ? { gridTemplateColumns: `280px minmax(0,1fr)${referenceColumnVisible ? referenceColumnTrack : ''}${browserPanelTrack}` }
          : undefined
  /** 拖拽时重建整条模板：主内容恒为 1fr，代码查看/浏览器两列跟在后面。 */
  const buildGridTemplate = (listTrack: string, referenceTrack: string) => `${listTrack} minmax(0,1fr)${referenceTrack}${browserPanelTrack}`
  const readGridTracks = (grid: HTMLElement) => window.getComputedStyle(grid).gridTemplateColumns.split(' ')
  const startTranscriptResize = (event: React.PointerEvent<HTMLElement>) => {
    const grid = transcriptGridRef.current
    if (!grid) return
    startResize(event, {
      measure: () => {
        const track = readGridTracks(grid)[0]
        const parsed = Number.parseFloat(track)
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
      },
      apply: (width) => {
        grid.style.gridTemplateColumns = buildGridTemplate(`${width}px`, referenceColumnVisible ? referenceColumnTrack : '')
      },
    })
  }
  const startReferenceColumnResize = (event: React.PointerEvent<HTMLElement>) => {
    const grid = transcriptGridRef.current
    if (!grid) return
    startReferenceResize(event, {
      measure: () => {
        const track = readGridTracks(grid)[2]
        const parsed = Number.parseFloat(track)
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
      },
      apply: (width) => {
        const tracks = readGridTracks(grid)
        grid.style.gridTemplateColumns = buildGridTemplate(tracks[0] ?? `${TRANSCRIPT_LIST_DEFAULT_WIDTH}px`, ` ${width}px`)
      },
    })
  }
  const toggleListCard = (event: React.MouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setListCardAnchor((current) => (current === anchor ? null : anchor))
  }
  const toggleReferenceCard = (event: React.MouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setReferenceCardAnchor((current) => (current === anchor ? null : anchor))
  }
  const renderProjectLinksButton = () => {
    return <ProjectHeaderActions projectId={projectId} onOpenRunTasks={() => setRunTasksOpen(true)} onOpenLinksManager={openProjectLinksManager} onOpenTerminal={() => void openRuntimeTerminal()} />
  }

  return (
    <div
      className="relative flex h-full flex-col"
      onContextMenu={(event) => {
        if (shouldSkipProjectPageContextMenu(event.target)) return
        event.preventDefault()
        setMenuPos({ x: event.clientX, y: event.clientY })
      }}
    >
      <div className="min-h-0 flex-1 overflow-x-hidden">
        <div className="project-flush flex h-full min-h-0 w-full min-w-0 flex-col">
          <TranscriptPageHeader
            project={project}
            navigateToPane={(pane) => navigate(`/project/${projectId}/${pane}`)}
            onOpenManualImport={() => setManualImportOpen(true)}
            onOpenImportCurrentOutput={() => {
              void handleImportCurrentOutput()
            }}
            hasTerminalOutput={hasTerminalOutput}
            isImporting={isImporting}
            renderProjectLinksButton={renderProjectLinksButton}
            saveErrorText={saveError}
            saveButtonDisabled={saveButtonDisabled}
            isSavingTranscript={isSavingTranscript}
            onSaveTranscript={() => {
              void handleSaveTranscript()
            }}
            t={t}
            isDevReady={isDevReady}
            isActive={isActive}
          />

          <div ref={transcriptGridRef} className={`grid min-h-0 flex-1 gap-[var(--component-gap)] min-[1080px]:grid-cols-[280px_minmax(0,1fr)] ${isFlushLayout ? 'is-flush is-flush-gap' : ''}`} style={transcriptLayoutGridStyle}>
            {!isNarrowViewport && isTranscriptListCollapsed && (
              <CollapsedSidebarRail expandLabel={t('transcript.expandListSidebar')} onExpand={() => setIsTranscriptListCollapsed(false)}>
                <SidebarRailItem label={t('transcript.listTitle')} active={listCardAnchor !== null} onClick={toggleListCard}>
                  <Files className="h-3.5 w-3.5" strokeWidth={1.8} />
                </SidebarRailItem>
                {summaries.slice(0, 8).map((item) => (
                  <SidebarRailItem
                    key={item.id}
                    label={item.title}
                    active={item.id === resolvedActiveTranscriptId}
                    onClick={() => {
                      handleSelectTranscript(item.id)
                    }}
                  >
                    <FileText className="h-3.5 w-3.5" strokeWidth={1.8} />
                  </SidebarRailItem>
                ))}
              </CollapsedSidebarRail>
            )}

            {showTranscriptListSidebar && (
              <div className="relative flex h-full min-h-0">
                <TranscriptListSidebar
                  className="project-flush-side"
                  listStatus={listStatus}
                  summaries={summaries}
                  resolvedActiveTranscriptId={resolvedActiveTranscriptId}
                  deletingTranscriptId={deletingTranscriptId}
                  transcriptCountLabel={transcriptCountLabel}
                  locale={locale}
                  formatDateTime={formatDateTime}
                  formatTranscriptSourceType={formatTranscriptSourceType}
                  onRefreshList={() => {
                    void rescanTranscriptFiles(projectId)
                    void loadProjectTranscripts(projectId)
                  }}
                  onSelectTranscript={handleSelectTranscript}
                  onRenameTranscript={(payload) => {
                    void handleRenameTranscript(payload)
                  }}
                  onDeleteTranscript={(payload) => {
                    setDeleteConfirmTarget(payload)
                  }}
                  t={t}
                />
                {!isNarrowViewport &&
                  (isFlushLayout ? (
                    <div className="absolute inset-y-0 right-0 z-20 flex">
                      <SidebarEdgeDivider isResizing={isTranscriptListResizing} onToggleCollapsed={() => setIsTranscriptListCollapsed(true)} onStartResize={startTranscriptResize} />
                    </div>
                  ) : (
                    <SidebarRailButton
                      side="left"
                      collapsed={false}
                      onClick={() => setIsTranscriptListCollapsed(true)}
                      onLongPress={startTranscriptResize}
                      resizing={isTranscriptListResizing}
                      longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                      className="absolute -right-5 top-1/2 z-20 -translate-y-1/2"
                      ariaLabel={t('transcript.collapseListSidebar')}
                    />
                  ))}
              </div>
            )}

            <TranscriptMainContent
              resolvedActiveTranscriptId={resolvedActiveTranscriptId}
              session={session}
              effectiveMode={effectiveMode}
              isNarrowViewport={isNarrowViewport}
              locale={locale}
              markdownComponents={markdownComponents}
              displayMarkdownText={previewMarkdownText}
              previewScrollRef={previewScrollRef}
              editorValue={editorValue}
              setEditorValue={setEditorValue}
              onSaveTranscript={(currentValue) => {
                void handleSaveTranscript(currentValue)
              }}
              onOpenShareModal={handleOpenShareModal}
              setTranscriptMode={setTranscriptMode}
              t={t}
              formatTranscriptSourceType={formatTranscriptSourceType}
            />
            {referenceColumnVisible && visibleReference && (
              <div className="relative flex h-full min-h-0">
                {isFlushLayout ? (
                  <div className="absolute inset-y-0 left-0 z-20 flex">
                    <SidebarEdgeDivider isResizing={isReferenceColumnResizing} onToggleCollapsed={() => setIsReferenceColumnCollapsed(true)} onStartResize={startReferenceColumnResize} />
                  </div>
                ) : (
                  <SidebarRailButton
                    side="right"
                    collapsed={false}
                    onClick={() => setIsReferenceColumnCollapsed(true)}
                    onLongPress={startReferenceColumnResize}
                    resizing={isReferenceColumnResizing}
                    longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                    className="absolute -left-5 top-1/2 z-20 -translate-y-1/2"
                    ariaLabel={t('referenceDrawer.collapseColumn')}
                  />
                )}
                <TranscriptReferencePanel projectId={project.id} projectPath={project.path} projectName={projectDisplayName(project)} reference={visibleReference} onClose={closeReferenceView} onOpenInCodeWorkspace={handleOpenReferenceInCodeWorkspace} />
              </div>
            )}
            {referenceRailVisible && visibleReference && (
              <CollapsedSidebarRail side="right" expandLabel={t('referenceDrawer.expandColumn')} onExpand={() => setIsReferenceColumnCollapsed(false)}>
                <SidebarRailItem label={visibleReference.relativePath} active={referenceCardAnchor !== null} tooltipSide="left" onClick={toggleReferenceCard}>
                  <FileCode2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                </SidebarRailItem>
              </CollapsedSidebarRail>
            )}
            {browserPanelDocked && <div ref={browserPanelDockSlotRef} className="browser-panel-dock-slot" style={{ gridColumn: referenceColumnVisible || referenceRailVisible ? '4 / 5' : '3 / 4' }} aria-hidden="true" />}
          </div>
        </div>
      </div>

      {menuPos && (
        <CardContextMenu
          x={menuPos.x}
          y={menuPos.y}
          onClose={() => setMenuPos(null)}
          {...cardContextMenuProps}
          onEditMetadata={() => setMetaDialogOpen(true)}
          onOpenRunTasks={() => setRunTasksOpen(true)}
          activePane="transcript"
          onOpenPane={(nextPane) => {
            if (nextPane === 'transcript') return
            navigate(`/project/${project.id}/${nextPane}`)
          }}
        />
      )}

      {metaDialogOpen && <ProjectMetaDialog open={metaDialogOpen} project={project} folders={folders} tags={tags} onClose={() => setMetaDialogOpen(false)} onSaveMeta={updateProjectMeta} />}

      {/* 条件挂载：关闭时零开销（不订阅 store、不执行任何弹窗渲染）。 */}
      {runTasksOpen && <RunTasksDialog project={project} open onClose={closeRunTasksDialog} />}

      {/* 折叠轨道卡片：内容与展开态侧栏同源，只是换了浮层外壳。 */}
      {listCardAnchor && (
        <CollapsedSidebarCard
          anchorElement={listCardAnchor}
          railWidth={railWidth}
          side="left"
          title={t('transcript.listTitle')}
          expandLabel={t('transcript.expandListSidebar')}
          onExpand={() => {
            setIsTranscriptListCollapsed(false)
            setListCardAnchor(null)
          }}
          onClose={() => setListCardAnchor(null)}
        >
          <TranscriptListSidebar
            variant="plain"
            listStatus={listStatus}
            summaries={summaries}
            resolvedActiveTranscriptId={resolvedActiveTranscriptId}
            deletingTranscriptId={deletingTranscriptId}
            transcriptCountLabel={transcriptCountLabel}
            locale={locale}
            formatDateTime={formatDateTime}
            formatTranscriptSourceType={formatTranscriptSourceType}
            onRefreshList={() => {
              void rescanTranscriptFiles(projectId)
              void loadProjectTranscripts(projectId)
            }}
            onSelectTranscript={handleSelectTranscript}
            onRenameTranscript={(payload) => {
              void handleRenameTranscript(payload)
            }}
            onDeleteTranscript={(payload) => {
              setDeleteConfirmTarget(payload)
            }}
            t={t}
          />
        </CollapsedSidebarCard>
      )}

      {referenceCardAnchor && visibleReference && (
        <CollapsedSidebarCard
          anchorElement={referenceCardAnchor}
          railWidth={railWidth}
          side="right"
          width={TRANSCRIPT_REFERENCE_CARD_WIDTH}
          title={t('referenceDrawer.panelTitle')}
          expandLabel={t('referenceDrawer.expandColumn')}
          onExpand={() => {
            setIsReferenceColumnCollapsed(false)
            setReferenceCardAnchor(null)
          }}
          onClose={() => setReferenceCardAnchor(null)}
        >
          <TranscriptReferencePanel variant="card" projectId={project.id} projectPath={project.path} projectName={projectDisplayName(project)} reference={visibleReference} onClose={closeReferenceView} onOpenInCodeWorkspace={handleOpenReferenceInCodeWorkspace} />
        </CollapsedSidebarCard>
      )}

      {/* 窄视口放不下第三列：引用退回浮层面板，保持与旧抽屉一致的阅读体验。 */}
      {visibleReference && !referenceColumnSupported
        ? createPortal(
            <div className="fixed inset-y-3 right-3 z-[80] flex w-[min(600px,calc(100vw-1.5rem))] overflow-hidden rounded-[24px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[var(--shadow-popover)] backdrop-blur-[18px]">
              <TranscriptReferencePanel variant="card" projectId={project.id} projectPath={project.path} projectName={projectDisplayName(project)} reference={visibleReference} onClose={closeReferenceView} onOpenInCodeWorkspace={handleOpenReferenceInCodeWorkspace} />
            </div>,
            document.body,
          )
        : null}

      <ManualTranscriptImportModal
        open={manualImportOpen}
        onClose={() => setManualImportOpen(false)}
        onImport={handleManualImport}
        project={{
          id: project.id,
          path: project.path,
          name: project.name,
          customName: project.customName,
        }}
        initialProjectId={projectId}
        submitting={isImportingManual}
        title={t('transcript.manualImportCurrentProjectTitle')}
        description={t('transcript.manualImportCurrentProjectDescription')}
        onImported={async () => {
          if (!projectId) return
          await loadProjectTranscripts(projectId)
          const latestTranscriptId = useAppStore.getState().transcriptSummariesByProjectId[projectId]?.[0]?.id
          if (!latestTranscriptId) return
          await openTranscript({ projectId, transcriptId: latestTranscriptId, initialMode: 'preview' })
        }}
      />

      <TranscriptShareModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        entries={shareEntries}
        hosts={shareHosts}
        port={sharePort}
        bindingMode={shareBindingMode}
        generating={isGeneratingShare}
        error={shareError}
        onGenerate={() => void handleGenerateShare()}
        onRevoke={(token) => void handleRevokeShare(token)}
        onRevokeAll={() => void handleRevokeAllShares()}
      />

      <DetailDocumentationCard
        docLinks={docLinks}
        projectId={projectId}
        docKindInput={docLinkState.docKindInput}
        setDocKindInput={docLinkState.setDocKindInput}
        docTitleInput={docTitleInput}
        setDocTitleInput={setDocTitleInput}
        docUrlInput={docUrlInput}
        setDocUrlInput={setDocUrlInput}
        docTagInput={docTagInput}
        setDocTagInput={setDocTagInput}
        docTagOptions={docLinkTagOptionsFromHook}
        docNoteInput={docNoteInput}
        setDocNoteInput={setDocNoteInput}
        docAccountInput={docAccountInput}
        setDocAccountInput={setDocAccountInput}
        docSecretInput={docSecretInput}
        setDocSecretInput={setDocSecretInput}
        docSshHostInput={docLinkState.docSshHostInput}
        setDocSshHostInput={docLinkState.setDocSshHostInput}
        docSshPortInput={docLinkState.docSshPortInput}
        setDocSshPortInput={docLinkState.setDocSshPortInput}
        docSshUsernameInput={docLinkState.docSshUsernameInput}
        setDocSshUsernameInput={docLinkState.setDocSshUsernameInput}
        docSshShortcutInput={docLinkState.docSshShortcutInput}
        setDocSshShortcutInput={docLinkState.setDocSshShortcutInput}
        docSshRouteInput={docLinkState.docSshRouteInput}
        setDocSshRouteInput={docLinkState.setDocSshRouteInput}
        docError={docError}
        setDocError={setDocError}
        onAddDocLink={handleAddDocLink}
        onAddDocTag={handleAddDocTag}
        onRenameDocTag={handleRenameDocTag}
        onRemoveDocTag={handleRemoveDocTag}
        onUpdateDocLink={handleUpdateDocLink}
        onSetDefaultDocLink={handleSetDefaultDocLink}
        onReorderDocLinks={handleReorderDocLinks}
        onRemoveDocLink={handleRemoveDocLink}
        onCopyDocLinkAccount={handleCopyDocLinkAccount}
        onCopyDocLinkSecret={handleCopyDocLinkSecret}
        onGetDocLinkSecret={handleGetDocLinkSecret}
        onOpenDocLink={handleOpenDocLink}
        settingsOpen={linkSettingsOpen}
        setSettingsOpen={setLinkSettingsOpen}
        hideCard
      />

      <TranscriptPreviewModals
        structuredPreview={structuredPreview}
        codePreview={codePreview}
        structuredPreviewMarkdown={structuredPreviewMarkdown}
        structuredPreviewComponents={structuredPreviewComponents}
        structuredPreviewCapture={structuredPreviewCapture}
        structuredPreviewCaptureLabel={structuredPreviewCaptureLabel}
        codePreviewCapture={codePreviewCapture}
        codePreviewCaptureLabel={codePreviewCaptureLabel}
        codePreviewLanguageLabel={codePreviewLanguageLabel}
        effectiveTheme={effectiveTheme}
        locale={locale}
        t={t}
        formatStructuredBlockKindLabel={formatStructuredBlockKindLabel}
        onCloseStructuredPreview={closeStructuredPreview}
        onCloseCodePreview={closeCodePreview}
      />

      <ModalShell
        open={Boolean(deleteConfirmTarget)}
        onClose={() => {
          if (deletingTranscriptId) return
          setDeleteConfirmTarget(null)
        }}
        widthClassName="max-w-[460px]"
        baseZIndex={1120}
        ariaLabel={t('transcript.deleteConfirmLabel')}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <p className="section-label mb-1">{t('transcript.listTitle')}</p>
            <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('transcript.deleteThisTranscript')}</p>
          </div>
          <button
            type="button"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => setDeleteConfirmTarget(null)}
            title={t('common.close')}
            disabled={Boolean(deletingTranscriptId)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-[14px] border border-[color:var(--color-destructive)]/22 bg-[color:var(--color-destructive-background)] px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-[color:var(--color-destructive)]">
            <AlertTriangle className="h-3.5 w-3.5" />
            {t('transcript.deleteThisTranscriptHint')}
          </p>
          <p className="mt-2 break-words text-[12px] text-[color:var(--color-foreground)]">{deleteConfirmTarget?.title}</p>
        </div>

        <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('transcript.deleteThisTranscriptIrreversible')}</p>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => setDeleteConfirmTarget(null)}
            disabled={Boolean(deletingTranscriptId)}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="inline-flex h-9 items-center justify-center rounded-full bg-[color:var(--color-destructive)] px-4 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => {
              void handleDeleteTranscript()
            }}
            disabled={Boolean(deletingTranscriptId)}
          >
            {deletingTranscriptId ? t('transcript.deleting') : t('transcript.confirmDelete')}
          </button>
        </div>
      </ModalShell>
    </div>
  )
}
