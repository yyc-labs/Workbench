import { FileType2 } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, MemoryRouter as Router, Routes } from 'react-router-dom'
import { TerminalWindowEffects } from './app/AppGlobalEffects'
import { AppHeaderSlotsProvider } from './app/AppHeaderSlots'
import { AppWindowTitleBar, WindowTitleSync } from './app/AppWindowTitleBar'
import { resolveTheme } from './app/windowTitle'
import { ProjectsRunTasksRail } from './components/terminal-collection/ProjectsRunTasksRail'
import { TerminalCollectionPanel } from './components/terminal-collection/TerminalCollectionPanel'
import { ToastViewport } from './components/ui/toast'
import { useI18n } from './i18n'
import { loadFilePreviewPageModule, loadGlobalAgentsPageModule, loadLearningCenterPageModule } from './lib/projectPagePreload'
import { useAppStore } from './stores/appStore'

const LearningCenterPage = lazy(() => loadLearningCenterPageModule().then((module) => ({ default: module.LearningCenterPage })))
const FilePreviewPage = lazy(() => loadFilePreviewPageModule().then((module) => ({ default: module.FilePreviewPage })))
const GlobalAgentsPage = lazy(() => loadGlobalAgentsPageModule().then((module) => ({ default: module.GlobalAgentsPage })))

function AppViewWindowFallback() {
  const { t } = useI18n()
  return <div className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
}

/**
 * 独立窗口专用引导：拉取配置(主题/语言)进 store 并同步到 document。
 * Agents 视图依赖项目等工作区状态，改走与主窗口一致的 initApp 水合链路。
 * 不包含主 App 的全局导航、手势、最近项目抽屉等能力，保证窗口被锁定在当前视图。
 */
function AppViewWindowBootstrap({ viewPath }: { viewPath: '/learning' | '/preview' | '/agents' | '/terminals' }) {
  const theme = useAppStore((state) => state.config.theme)
  const initApp = useAppStore((state) => state.initApp)
  const { locale } = useI18n()

  useEffect(() => {
    if (viewPath === '/agents' || viewPath === '/terminals') {
      void initApp()
      return
    }
    let alive = true
    void window.electronAPI
      .getConfig()
      .then((config) => {
        if (!alive) return
        useAppStore.setState((state) => ({ config: { ...state.config, ...config } }))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [initApp, viewPath])

  useEffect(() => {
    const applyTheme = () => {
      const nextTheme = resolveTheme(theme)
      document.documentElement.setAttribute('data-theme-mode', theme)
      document.documentElement.setAttribute('data-theme', nextTheme)
      document.documentElement.style.colorScheme = nextTheme
      document.documentElement.style.backgroundColor = nextTheme === 'dark' ? '#09090b' : '#f5f7fb'
    }
    applyTheme()

    if (theme !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onSystemThemeChange = () => applyTheme()
    media.addEventListener('change', onSystemThemeChange)
    return () => media.removeEventListener('change', onSystemThemeChange)
  }, [theme])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  return null
}

function AgentsWindowEventsBridge() {
  // 排队真相在主进程：独立窗口只管读写同一份队列，不需要本窗口派发器，终止后排队项照常自动发出。

  const applyRuntimeBroadcast = useAppStore((state) => state.applyAgentRuntimeBroadcast)
  const applyApprovalEvent = useAppStore((state) => state.applyApprovalEvent)
  const loadApprovals = useAppStore((state) => state.loadApprovals)
  const requestAgentOpenThread = useAppStore((state) => state.requestAgentOpenThread)
  useEffect(() => {
    void loadApprovals()
    // 统一会话广播：页面自己归约 event/snapshot，这里补会话目录（角标/判忙）与 native 瞬时信号。
    const disposeRuntime = window.electronAPI.onAgentRuntimeEvent((payload) => {
      if (payload.kind === 'session-meta' || payload.kind === 'native-signal') applyRuntimeBroadcast(payload)
    })
    const disposeApproval = window.electronAPI.onApprovalEvent(applyApprovalEvent)
    // 先收下目标再交给页面消费：窗口懒加载/页面未挂载时也不会丢。
    const disposeOpenThread = window.electronAPI.onApprovalOpenThread(requestAgentOpenThread)
    // 独立 Agents 窗口也要镜像浏览器标签与运行态：右 rail 的浏览器 tab 直接用 store。
    const store = () => useAppStore.getState()
    const disposeBrowserState = window.electronAPI.onBrowserPanelState((state) => store().applyBrowserPanelViewState(state))
    const disposeBrowserAdded = window.electronAPI.onBrowserPanelTabAdded(({ tab }) => store().upsertBrowserPanelTabRecord(tab))
    const disposeBrowserRemoved = window.electronAPI.onBrowserPanelTabRemoved(({ tabId }) => store().removeBrowserPanelTabRecord(tabId))
    const disposeBrowserDownload = window.electronAPI.onBrowserPanelDownload((download) => store().applyBrowserPanelDownload(download))
    void window.electronAPI
      .listBrowserPanelDownloads()
      .then((downloads) => store().syncBrowserPanelDownloads(downloads))
      .catch(() => undefined)
    // 网页标注：独立 Agents 窗口的右栏同样可以进入标注模式，事件必须落到本窗口 store。
    const disposeBrowserAnnotation = window.electronAPI.onBrowserPanelAnnotation((event) => {
      if (event.type === 'created') store().addBrowserPanelAnnotation(event.annotation)
      else if (event.type === 'updated') store().updateBrowserPanelAnnotation(event.annotation)
      else if (event.type === 'removed') store().dropBrowserPanelAnnotation(event.tabId, event.annotationId)
      else {
        if (store().browserPanelAnnotatingTabId === event.tabId) store().setBrowserPanelAnnotatingTabId(null)
        if (event.reason === 'navigated') store().clearBrowserPanelAnnotations(event.tabId)
      }
    })
    return () => {
      disposeRuntime()
      disposeApproval()
      disposeOpenThread()
      disposeBrowserState()
      disposeBrowserAdded()
      disposeBrowserRemoved()
      disposeBrowserDownload()
      disposeBrowserAnnotation()
    }
  }, [applyRuntimeBroadcast, applyApprovalEvent, loadApprovals, requestAgentOpenThread])
  return null
}

function AppViewWindowApp({ viewPath }: { viewPath: '/learning' | '/preview' | '/agents' }) {
  return (
    <Router initialEntries={[viewPath]}>
      <AppHeaderSlotsProvider>
        <AppViewWindowBootstrap viewPath={viewPath} />
        {viewPath === '/preview' ? <FilePreviewWindowDropListener /> : null}
        {viewPath === '/agents' ? <AgentsWindowEventsBridge /> : null}
        <WindowTitleSync />
        {/* 独立窗口要有通知出口：Agents 窗口里的设置面板保存、压缩与撤销反馈都走 toast。 */}
        <ToastViewport />
        <div className="app-shell">
          <AppWindowTitleBar />
          <div className="app-content">
            <Suspense fallback={<AppViewWindowFallback />}>
              <Routes>
                {viewPath === '/learning' ? <Route path="/learning" element={<LearningCenterPage />} /> : null}
                {viewPath === '/preview' ? <Route path="/preview" element={<FilePreviewPage />} /> : null}
                {viewPath === '/agents' ? <Route path="/agents" element={<GlobalAgentsPage />} /> : null}
                <Route path="*" element={<Navigate to={viewPath} replace />} />
              </Routes>
            </Suspense>
          </div>
        </div>
      </AppHeaderSlotsProvider>
    </Router>
  )
}

/**
 * 独立窗口的文件拖拽接收：按文件系统类型分流，目录在这里不添加项目，
 * 第一个普通文件（含预览页暂不支持的格式）交给 open 回调。
 */
function ViewWindowDropListener({ open, title, description }: { open: (path: string) => void; title: string; description: string }) {
  const [isDragOver, setIsDragOver] = useState(false)
  const isDragOverRef = useRef(false)
  const dragHeartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const lastDragOverAtRef = useRef(0)

  const setDragOverlay = useCallback((next: boolean) => {
    if (isDragOverRef.current === next) return
    isDragOverRef.current = next
    setIsDragOver(next)
  }, [])

  const stopDragTracking = useCallback(() => {
    if (dragHeartbeatRef.current) {
      clearInterval(dragHeartbeatRef.current)
      dragHeartbeatRef.current = null
    }
    setDragOverlay(false)
  }, [setDragOverlay])

  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      const types = event.dataTransfer?.types
      const hasFiles = Boolean(types && (types.includes('Files') || (types as unknown as { contains?: (value: string) => boolean }).contains?.('Files')))
      if (!hasFiles) return

      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      setDragOverlay(true)
      lastDragOverAtRef.current = performance.now()

      if (!dragHeartbeatRef.current) {
        dragHeartbeatRef.current = setInterval(() => {
          if (performance.now() - lastDragOverAtRef.current > 180) {
            stopDragTracking()
          }
        }, 120)
      }
    }

    const onDrop = async (event: DragEvent) => {
      event.preventDefault()
      stopDragTracking()
      const files = event.dataTransfer?.files
      if (!files || files.length === 0) return

      const api = window.electronAPI
      const getPathForFile = typeof api.getPathForFile === 'function' ? api.getPathForFile : undefined
      const droppedPaths: string[] = []
      for (const file of files) {
        const fileWithPath = file as File & { path?: string }
        const path = (getPathForFile?.(fileWithPath) || fileWithPath.path || '').trim()
        if (path) droppedPaths.push(path)
      }
      try {
        const plan = await api.planDroppedPaths(droppedPaths)
        const filePath = plan.filePaths[0]
        if (filePath) open(filePath)
      } catch (error) {
        console.error('[ViewWindowDropListener] drop plan failed:', error)
      }
    }

    document.addEventListener('dragover', onDragOver)
    document.addEventListener('drop', onDrop)
    window.addEventListener('blur', stopDragTracking)
    return () => {
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('drop', onDrop)
      window.removeEventListener('blur', stopDragTracking)
      stopDragTracking()
    }
  }, [open, setDragOverlay, stopDragTracking])

  if (!isDragOver) return null

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[10001] flex items-center justify-center drag-overlay-border border-4 border-dashed"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--color-primary) 10%, transparent)',
        borderColor: 'color-mix(in srgb, var(--color-primary) 28%, transparent)',
      }}
    >
      <div className="text-center">
        <div className="quiet-control mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-[28px]" style={{ color: 'var(--color-primary)' }}>
          <FileType2 className="h-9 w-9" strokeWidth={1.5} />
        </div>
        <p className="text-xl font-medium text-[color:var(--color-foreground)]">{title}</p>
        <p className="mt-2 text-sm text-[color:var(--color-muted-foreground)]">{description}</p>
      </div>
    </div>
  )
}

function FilePreviewWindowDropListener() {
  const { t } = useI18n()
  const openFilePreview = useAppStore((state) => state.openFilePreview)
  return <ViewWindowDropListener title={t('filePreview.dropToOpen')} description={t('filePreview.dropDescription')} open={(path) => void openFilePreview(path, { refreshHistory: true })} />
}

export function LearningCenterWindowApp() {
  return <AppViewWindowApp viewPath="/learning" />
}

export function FilePreviewWindowApp() {
  return <AppViewWindowApp viewPath="/preview" />
}

export function AgentsWindowApp() {
  return <AppViewWindowApp viewPath="/agents" />
}

/**
 * 终端集合独立窗口布局：左栏「项目 + 启动任务」总览（覆盖所有项目），
 * 右栏复用集合面板（终端视图 + 当前项目终端列表）。
 */
function TerminalsWindowWorkspace() {
  const [focusProjectId, setFocusProjectId] = useState<string | undefined>(undefined)
  return (
    <div className="absolute inset-0 flex">
      <ProjectsRunTasksRail focusProjectId={focusProjectId} onFocusProject={setFocusProjectId} />
      <div className="relative min-w-0 flex-1">
        <TerminalCollectionPanel standalone contextProjectId={focusProjectId} />
      </div>
    </div>
  )
}

/**
 * 终端集合独立窗口：不走路由页，铺满「项目启动任务总览 + 终端面板」。
 * 数据链路 = initApp 水合 + 进程/清单/任务/运行时事件（TerminalWindowEffects + 主窗口侧输出扇出）。
 */
export function TerminalCollectionWindowApp() {
  return (
    <Router initialEntries={['/terminals']}>
      <AppHeaderSlotsProvider>
        <AppViewWindowBootstrap viewPath="/terminals" />
        <TerminalWindowEffects />
        <WindowTitleSync />
        <div className="app-shell">
          <AppWindowTitleBar />
          <div className="app-content" style={{ position: 'relative' }}>
            <TerminalsWindowWorkspace />
          </div>
        </div>
      </AppHeaderSlotsProvider>
    </Router>
  )
}
