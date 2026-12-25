import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import type { ApprovalRequest } from '../../shared/approval/types'
import { GlobalSidebarGestureHost } from '../components/GlobalSidebarGestureHost'
import { GlobalTitleTooltipBridge } from '../components/GlobalTitleTooltipBridge'
import { HistoryGestureStage } from '../components/HistoryGestureStage'
// import { FolderOpen, Map } from 'lucide-react' // 暂时隐藏右下角悬浮入口，恢复按钮时一并恢复
import { ProjectDocLinksDialog } from '../components/ProjectDocLinksDialog'
import { RecentProjectsDrawer, RecentProjectsMetaDialogHost } from '../components/RecentProjectsDrawer'
import { DockerLaunchPromptDialog } from '../components/run-tasks/DockerLaunchPromptDialog'
import { ScaleChangeCapsule } from '../components/ScaleChangeCapsule'
import { ToastViewport, toast } from '../components/ui/toast'
import { readEffectiveTheme } from '../hooks/useEffectiveTheme'
import { navigateHomeWithStartupDefaultReset, useMouseGestureNavigator } from '../hooks/useMouseGestureNavigator'
import { useI18n } from '../i18n'
import { isDemoApproval } from '../lib/agentDemo'
import { isAgentThreadBusy } from '../lib/agentRuntimeState'
import { APP_HOST_SHORTCUT_EVENT, dispatchHostShortcut } from '../lib/appHostShortcut'
import { openBrowserInAgentRail } from '../lib/browserPanelEvents'
import { consumeBrowserPanelGesture, getBrowserPanelGuestRect } from '../lib/browserPanelGuestBridge'
import { matchesBrowserPanelAccelerator } from '../lib/browserPanelModel'
import { readBrowserCardBounds, readBrowserCardDisplayState, readBrowserCardPinned, subscribeBrowserPanelStorage, writeBrowserCardBounds, writeBrowserCardDisplayState, writeBrowserCardPinned } from '../lib/browserPanelStorage'
import { dispatchPreviewMouseGesture, type PreviewMouseGestureMessage } from '../lib/previewMouseGesture'
import { preloadProjectPane } from '../lib/projectPagePreload'
import { getProjectIdFromPath } from '../lib/routeProjectContext'
import { matchesTerminalCollectionAccelerator } from '../lib/terminalCollectionAccelerator'
import { installWheelAxisScroll } from '../lib/wheelAxisScroll'
import { runtimeManager } from '../runtime/RuntimeManager'
import { useAppStore } from '../stores/appStore'
import { activeAgentRuntimeThreadKey, subscribeAgentRuntimeEvents } from '../stores/appStore.agentRuntimeSlice'
import { GlobalProjectDropListener } from './GlobalProjectDropListener'
import { RemotePairingToastListener } from './RemotePairingToastListener'
import { RouteCatalogDialogHost } from './RouteCatalogDialog'
import { TaskbarAttentionSync } from './TaskbarAttentionSync'
import { TextInputContextMenuHost } from './TextInputContextMenuHost'
import { TextSelectionContextMenuHost } from './TextSelectionContextMenuHost'
import { resolveTheme } from './windowTitle'

function ThemeSync() {
  const theme = useAppStore((s) => s.config.theme)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const applyTheme = () => {
      const nextTheme = resolveTheme(theme)
      if (document.documentElement.getAttribute('data-theme-mode') !== theme) {
        document.documentElement.setAttribute('data-theme-mode', theme)
      }
      if (document.documentElement.getAttribute('data-theme') !== nextTheme) {
        document.documentElement.setAttribute('data-theme', nextTheme)
      }
      document.documentElement.style.colorScheme = nextTheme
      document.documentElement.style.backgroundColor = nextTheme === 'dark' ? '#09090b' : '#f5f7fb'
    }

    applyTheme()

    if (theme !== 'system') return

    const onSystemThemeChange = () => applyTheme()
    media.addEventListener('change', onSystemThemeChange)
    return () => media.removeEventListener('change', onSystemThemeChange)
  }, [theme])

  return null
}

function LocaleSync() {
  const { locale } = useI18n()

  useEffect(() => {
    if (document.documentElement.lang !== locale) {
      document.documentElement.lang = locale
    }
  }, [locale])

  return null
}

/** 组件间隔距离（设置项 componentGapDistance）落到全局 CSS 变量，页面 gap 统一消费 var(--component-gap)。 */
function ComponentGapSync() {
  const gap = useAppStore((s) => s.config.componentGapDistance ?? 12)

  useEffect(() => {
    document.documentElement.style.setProperty('--component-gap', `${gap}px`)
  }, [gap])

  return null
}

function ProcessOutputListener() {
  const appendOutput = useAppStore((s) => s.appendOutput)
  const updateProcessStatus = useAppStore((s) => s.updateProcessStatus)
  const handleProcessExit = useAppStore((s) => s.handleProcessExit)
  const refreshRuntimeState = useAppStore((s) => s.refreshRuntimeState)

  useEffect(() => {
    const unsubOutput = window.electronAPI.onProcessOutput(({ projectId, data }) => {
      appendOutput(projectId, data)
    })
    const unsubStatus = window.electronAPI.onProcessStatus(({ projectId, status }) => {
      updateProcessStatus(projectId, status)
      void refreshRuntimeState('sessions')
    })
    const unsubExit = window.electronAPI.onProcessExit(({ projectId, code }) => {
      handleProcessExit(projectId, code)
      void refreshRuntimeState('sessions')
    })
    return () => {
      unsubOutput()
      unsubStatus()
      unsubExit()
    }
  }, [appendOutput, updateProcessStatus, handleProcessExit, refreshRuntimeState])

  return null
}

/**
 * 终端清单全局订阅：启动时取一次轻量快照建立基线，之后只应用主进程推送的
 * upsert/remove 增量事件（带 revision 守卫）。面板隐藏期间同样保持更新，
 * 重新打开不依赖旧快照修正；不再有 5s 重量级轮询。
 */
function TerminalInventoryListener() {
  const applyTerminalInventorySnapshot = useAppStore((s) => s.applyTerminalInventorySnapshot)
  const applyTerminalInventoryEvent = useAppStore((s) => s.applyTerminalInventoryEvent)

  useEffect(() => {
    let cancelled = false
    // 初始快照：renderer 刷新/重启后重建基线；与增量事件的竞态由 revision 守卫解决。
    void (async () => {
      try {
        const snapshot = await window.electronAPI.getTerminalInventorySnapshot()
        if (cancelled) return
        applyTerminalInventorySnapshot(snapshot)
      } catch {
        // 快照失败：保留现状，等待增量事件修正。
      }
    })()
    const unsubscribe = window.electronAPI.onTerminalInventoryChanged((event) => {
      applyTerminalInventoryEvent(event)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [applyTerminalInventoryEvent, applyTerminalInventorySnapshot])

  return null
}

/** Agent shell pool mirror: baseline snapshot + live slot/output events. */
function ShellPoolListener() {
  const applyShellPoolSnapshot = useAppStore((s) => s.applyShellPoolSnapshot)
  const applyShellPoolEvent = useAppStore((s) => s.applyShellPoolEvent)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const slots = await window.electronAPI.listAgentShellSlots()
        if (!cancelled) applyShellPoolSnapshot(slots)
      } catch {
        // baseline failure: live events still keep the mirror usable
      }
    })()
    const unsubscribe = window.electronAPI.onShellPoolEvent((event) => applyShellPoolEvent(event))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [applyShellPoolEvent, applyShellPoolSnapshot])

  return null
}

function RunTaskProgressListener() {
  const updateRunTaskStates = useAppStore((s) => s.updateRunTaskStates)
  const reconcileRunTaskStates = useAppStore((s) => s.reconcileRunTaskStates)
  const handleRunTaskConfigChanged = useAppStore((s) => s.handleRunTaskConfigChanged)

  useEffect(() => {
    return window.electronAPI.onRunTaskProgress((event) => {
      updateRunTaskStates(event)
    })
  }, [updateRunTaskStates])

  // The project's run-task config file was edited outside the run-tasks
  // dialog — reload the cached config so cards and link popovers catch up.
  useEffect(() => {
    return window.electronAPI.onRunTaskConfigChanged((projectPath) => {
      void handleRunTaskConfigChanged(projectPath)
    })
  }, [handleRunTaskConfigChanged])

  // Progress IPC events can be missed; periodically adopt the scheduler's
  // authoritative snapshot so cards never stay stuck on a phantom state.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void reconcileRunTaskStates()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [reconcileRunTaskStates])

  return null
}

function TranscriptImportListener() {
  const navigate = useNavigate()
  const upsertTranscriptSession = useAppStore((s) => s.upsertTranscriptSession)
  const loadProjectTranscripts = useAppStore((s) => s.loadProjectTranscripts)

  useEffect(() => {
    return window.electronAPI.onTranscriptImported(({ session, openViewer }) => {
      upsertTranscriptSession(session, { activate: true, initialMode: 'preview' })
      if (openViewer) {
        navigate(`/project/${session.projectId}/transcript`)
      }
    })
  }, [navigate, upsertTranscriptSession])

  // External tools wrote/removed .yworkbench/transcripts files — main already
  // rescanned; refetch the list so new records appear without a manual refresh.
  useEffect(() => {
    return window.electronAPI.onTranscriptFilesChanged(({ projectId }) => {
      void loadProjectTranscripts(projectId)
    })
  }, [loadProjectTranscripts])

  return null
}

function RuntimeStateListener() {
  const projectIds = useAppStore((s) =>
    s.projects
      .map((p) => p.id)
      .sort()
      .join(','),
  )
  const refreshRuntimeState = useAppStore((s) => s.refreshRuntimeState)

  useEffect(() => {
    if (!projectIds) return

    const unsubscribe = window.electronAPI.onRuntimeStateChanged(({ reason }) => {
      switch (reason) {
        case 'runtime-started':
        case 'tmux-killed':
        case 'terminal-stop-all':
        case 'runtime-registry-cleared':
          void refreshRuntimeState('all')
          break
        case 'terminal-opened':
        case 'terminal-focused':
          void refreshRuntimeState('sessions')
          break
        default:
          break
      }
    })

    return () => unsubscribe()
  }, [projectIds, refreshRuntimeState])

  return null
}

function SessionPoller() {
  const projectIds = useAppStore((s) =>
    s.projects
      .map((p) => p.id)
      .sort()
      .join(','),
  )
  const projects = useAppStore((s) => s.projects)
  const runtimeEntriesKey = useAppStore((s) =>
    Object.values(s.runtimeEntries)
      .map((entry) => `${entry.projectId}:${entry.sessionName}:${entry.mode ?? ''}`)
      .sort()
      .join('|'),
  )
  const processStatusesKey = useAppStore((s) =>
    Object.entries(s.processes)
      .map(([projectId, process]) => `${projectId}:${process.status}`)
      .sort()
      .join('|'),
  )
  const refreshRuntimeState = useAppStore((s) => s.refreshRuntimeState)
  const hasRuntimeEntries = runtimeEntriesKey.length > 0
  const hasLiveProcesses = processStatusesKey.includes(':running') || processStatusesKey.includes(':stopping')
  const shouldPollSessions = hasRuntimeEntries || hasLiveProcesses
  const shouldRefreshOnFocus = hasRuntimeEntries || hasLiveProcesses

  useEffect(() => {
    if (projects.length === 0 || !shouldPollSessions) {
      runtimeManager.stopPolling()
      return
    }
    runtimeManager.startPolling(() => {
      void refreshRuntimeState('sessions')
    }, 10000)
    return () => runtimeManager.stopPolling()
  }, [projectIds, projects.length, shouldPollSessions, refreshRuntimeState])

  useEffect(() => {
    if (projects.length === 0 || !shouldRefreshOnFocus) return

    const refreshNow = () => {
      void refreshRuntimeState('all')
    }

    const onFocus = () => refreshNow()
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshNow()
      }
    }

    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [projectIds, projects.length, refreshRuntimeState, shouldRefreshOnFocus])

  return null
}

/**
 * 把每次 location 变更折叠进路由历史栈。组合手势需要随机读「后退 N 步落在哪」，
 * 而 MemoryRouter 不暴露这份信息，因此由这里作为唯一的写入方维护。
 */
/** 全局「优先垂直，其次水平」的滚轮轴向适配，横向滚动的标签栏/胶囊行都免写代码。 */
function WheelAxisScroll() {
  useEffect(() => installWheelAxisScroll(), [])

  return null
}

function RouteHistoryRecorder() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const recordRoute = useAppStore((s) => s.recordRoute)
  const lastKeyRef = useRef<string | null>(null)

  useEffect(() => {
    // StrictMode 会把 effect 跑两遍，一次 location 变更也只能折叠一次，否则 push 会凭空多出一格。
    if (lastKeyRef.current === location.key) return
    lastKeyRef.current = location.key
    recordRoute(location.pathname, navigationType === 'POP' ? 'pop' : navigationType === 'REPLACE' ? 'replace' : 'push', location.key)
  }, [location.key, location.pathname, navigationType, recordRoute])

  return null
}

function MouseGestureNavigatorOverlay() {
  const hint = useMouseGestureNavigator()

  if (!hint.visible) return null

  const pathPoints = hint.cursor ? [...hint.points, hint.cursor] : hint.points
  const polylinePoints = pathPoints.map((p) => `${p.x},${p.y}`).join(' ')
  const startPoint = pathPoints[0]
  const endPoint = pathPoints[pathPoints.length - 1]

  const strokeColor = hint.status === 'ready' ? (hint.action === 'back' ? 'var(--color-warning)' : hint.action === 'history' ? 'var(--color-primary)' : 'var(--color-success)') : hint.status === 'invalid' ? 'var(--color-destructive)' : 'var(--color-muted-foreground)'

  return (
    <div className="pointer-events-none fixed inset-0 z-[20050]">
      {/* 历史模式改全屏舞台：放在轨迹之前，让指针轨迹与光标仍然画在遮罩之上。 */}
      {hint.history ? <HistoryGestureStage preview={hint.history} status={hint.status} /> : null}
      <svg className="h-full w-full">
        {polylinePoints.length > 0 ? <polyline points={polylinePoints} fill="none" stroke={strokeColor} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.82 }} /> : null}
        {startPoint ? <circle cx={startPoint.x} cy={startPoint.y} r={4} fill={strokeColor} style={{ opacity: 0.75 }} /> : null}
        {endPoint ? <circle cx={endPoint.x} cy={endPoint.y} r={5} fill={strokeColor} /> : null}
      </svg>
      {/* 顶部胶囊只在单步手势时出现；历史模式下全屏舞台已经说明了去向，不再重复一遍。 */}
      {hint.history ? null : (
        <div className="fixed left-1/2 top-4 -translate-x-1/2">
          <div
            className="mouse-gesture-hint rounded-[14px] px-3 py-2 text-xs text-[color:var(--color-foreground)]"
            style={{
              background: 'var(--color-popover)',
              border: '1px solid var(--color-border)',
            }}
          >
            <div className="whitespace-nowrap">{hint.label}</div>
          </div>
        </div>
      )}
    </div>
  )
}

function GlobalRecentProjectsDrawerHost() {
  const location = useLocation()
  const navigate = useNavigate()
  const updateLastOpened = useAppStore((s) => s.updateLastOpened)
  const clearProjectLastOpened = useAppStore((s) => s.clearProjectLastOpened)
  const [open, setOpen] = useState(false)
  const [metaDialogProjectId, setMetaDialogProjectId] = useState<string | null>(null)
  const [docLinksProjectId, setDocLinksProjectId] = useState<string | null>(null)
  const { t } = useI18n()

  const currentProjectId = useMemo(() => getProjectIdFromPath(location.pathname), [location.pathname])

  useEffect(() => {
    const onOpenRecentDrawer = () => setOpen(true)
    const onToggleRecentDrawer = () => setOpen((prev) => !prev)
    window.addEventListener('app:open-recent-project-drawer', onOpenRecentDrawer as EventListener)
    window.addEventListener('app:toggle-recent-project-drawer', onToggleRecentDrawer as EventListener)
    return () => {
      window.removeEventListener('app:open-recent-project-drawer', onOpenRecentDrawer as EventListener)
      window.removeEventListener('app:toggle-recent-project-drawer', onToggleRecentDrawer as EventListener)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault()
        if (event.repeat) return
        setOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Stable callbacks: the host re-renders on every route change; memoized
  // RecentProjectsDrawer / RecentProjectsMetaDialogHost must not follow.
  const closeDrawer = useCallback(() => setOpen(false), [])
  const handleSelectProject = useCallback(
    (projectId: string) => {
      updateLastOpened(projectId)
      setOpen(false)
      navigate(`/project/${projectId}/code`)
    },
    [updateLastOpened, navigate],
  )
  const handleMoveProjectToBottom = useCallback(
    (projectId: string) => {
      void clearProjectLastOpened(projectId)
    },
    [clearProjectLastOpened],
  )
  const closeMetaDialog = useCallback(() => setMetaDialogProjectId(null), [])
  const docLinksProject = useAppStore((s) => (docLinksProjectId ? s.projects.find((project) => project.id === docLinksProjectId) : undefined))
  const closeDocLinksDialog = useCallback(() => setDocLinksProjectId(null), [])

  return (
    <>
      {/* 暂时隐藏右下角悬浮入口（路由目录 / 全部项目），需要时恢复此处注释。 */}
      {/* <div className="fixed bottom-5 right-5 z-[91] flex items-center gap-2">
        <button
          type="button"
          className="quiet-control inline-flex items-center gap-1.5 rounded-full border-0 px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          onClick={() => window.dispatchEvent(new CustomEvent('app:open-route-catalog'))}
          title={`${t('common.routeCatalog.title')} (${t('common.routeCatalog.shortcutHint')})`}
        >
          <Map className="h-3.5 w-3.5" />
          {t('common.routeCatalog.title')}
        </button>
        <button
          type="button"
          className="quiet-control inline-flex items-center gap-1.5 rounded-full border-0 px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          onClick={() => setOpen(true)}
          title={`${t('common.recentProjects')} (${t('common.recentProjectsHint')})`}
        >
          <FolderOpen className="h-3.5 w-3.5" />
          {t('common.recentProjects')}
        </button>
      </div> */}

      <RecentProjectsDrawer open={open} currentProjectId={currentProjectId} onClose={closeDrawer} onSelectProject={handleSelectProject} onMoveToBottom={handleMoveProjectToBottom} onEditProjectMetadata={setMetaDialogProjectId} onManageProjectLinks={setDocLinksProjectId} />

      {metaDialogProjectId && <RecentProjectsMetaDialogHost projectId={metaDialogProjectId} onClose={closeMetaDialog} />}
      {docLinksProject && <ProjectDocLinksDialog open project={docLinksProject} onClose={closeDocLinksDialog} />}
    </>
  )
}

function GlobalHomeShortcutListener() {
  const location = useLocation()
  const navigate = useNavigate()
  const behavior = useAppStore((s) => s.config.shortcutPreferences?.globalHomeShortcutBehavior ?? 'home')

  useEffect(() => {
    return window.electronAPI.onGlobalHomeShortcut(() => {
      // 主进程已负责把主窗口恢复到前台；「恢复窗口」档只做这一步，不改当前页面。
      if (behavior === 'restore-window') return
      navigateHomeWithStartupDefaultReset(navigate, location.pathname)
    })
  }, [behavior, location.pathname, navigate])

  return null
}

function AppNavigateListener() {
  const navigate = useNavigate()

  useEffect(() => {
    return window.electronAPI.onAppNavigate(({ path }) => {
      if (typeof path !== 'string' || !path.trim()) return
      navigate(path)
    })
  }, [navigate])

  return null
}

function FilePreviewOpenListener() {
  const navigate = useNavigate()
  const openFilePreview = useAppStore((state) => state.openFilePreview)

  // 冷启动「打开方式」：主进程把 argv 里的文件记成待处理路径后，主窗口仍落在首页，
  // 预览页尚未挂载没人消费；这里先消费并打开文件，再进入预览页。
  useEffect(() => {
    void window.electronAPI.consumePendingFilePreviewOpen().then((request) => {
      if (!request?.path) return
      void openFilePreview(request.path, { refreshHistory: true })
      navigate('/preview')
    })
  }, [navigate, openFilePreview])

  useEffect(
    () =>
      window.electronAPI.onFilePreviewOpenRequested(({ path }) => {
        if (!path) return
        navigate('/preview')
      }),
    [navigate],
  )
  return null
}

function ProjectRoutePreloader() {
  const location = useLocation()

  useEffect(() => {
    const segments = location.pathname.split('/').filter(Boolean)
    if (segments[0] !== 'project' || !segments[1]) return
    preloadProjectPane(segments[2])
  }, [location.pathname])

  return null
}

function GlobalThemeShortcutListener() {
  const setTheme = useAppStore((s) => s.setTheme)

  useEffect(() => {
    return window.electronAPI.onGlobalThemeShortcut(() => {
      const currentTheme = readEffectiveTheme()
      void setTheme(currentTheme === 'dark' ? 'light' : 'dark')
    })
  }, [setTheme])

  return null
}

/** 终端集合面板开关：应用内快捷键（非系统级 globalShortcut），仅应用聚焦时生效。 */
function TerminalCollectionShortcutListener() {
  const toggleTerminalCollection = useAppStore((s) => s.toggleTerminalCollection)
  const accelerator = useAppStore((s) => s.config.shortcutPreferences?.floatingTerminalToggleAccelerator ?? 'CommandOrControl+J')
  const location = useLocation()
  // 项目路由上下文：面板聚合所有项目终端，项目内 Ctrl+J 直接定位该项目的终端。
  const contextProjectId = useMemo(() => getProjectIdFromPath(location.pathname), [location.pathname])

  useEffect(() => {
    if (accelerator === 'disabled') return
    const onKeyDown = (event: KeyboardEvent) => {
      // 按住连发的 repeat 事件必须忽略：否则第二次触发会把刚弹出的面板立刻隐藏（表现为闪一下就没了）。
      if (event.repeat) return
      if (!(event.ctrlKey || event.metaKey)) return
      if (!matchesTerminalCollectionAccelerator(accelerator, { key: event.key, code: event.code, shiftKey: event.shiftKey })) return
      event.preventDefault()
      event.stopPropagation()
      void toggleTerminalCollection(contextProjectId)
    }
    // 访客面（HTML 预览 webview / PDF iframe / 内置浏览器面板自身的 webview）回传的组合键：
    // 键盘焦点不在宿主文档里，拿不到 keydown，只能由访客转发。
    const onHostShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; code?: string; shiftKey?: boolean; repeat?: boolean }>).detail
      if (!detail?.key || detail.repeat) return
      if (!matchesTerminalCollectionAccelerator(accelerator, { key: detail.key, code: detail.code, shiftKey: Boolean(detail.shiftKey) })) return
      void toggleTerminalCollection(contextProjectId)
    }
    // capture 阶段拦截：优先于 xterm/输入框，保证终端聚焦时也能开合面板。
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener(APP_HOST_SHORTCUT_EVENT, onHostShortcut)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener(APP_HOST_SHORTCUT_EVENT, onHostShortcut)
    }
  }, [accelerator, contextProjectId, toggleTerminalCollection])

  // 全局右键手势「向上滑」：与 Ctrl+J 等价的开合入口（手势识别在 useMouseGestureNavigator）。
  useEffect(() => {
    const onToggleByGesture = () => {
      void toggleTerminalCollection(contextProjectId)
    }
    window.addEventListener('app:toggle-terminal-collection', onToggleByGesture as EventListener)
    return () => window.removeEventListener('app:toggle-terminal-collection', onToggleByGesture as EventListener)
  }, [contextProjectId, toggleTerminalCollection])

  return null
}

/**
 * 内置浏览器面板开关：应用内全局快捷键（非系统级 globalShortcut），任何页面都能开合。
 * 宿主文档里的按键走 `keydown`；访客面（HTML 预览 webview / PDF iframe / 面板自身 webview）
 * 把组合键回传后走 `app:host-shortcut`，两路共用同一套加速键匹配。
 */
function BrowserPanelShortcutListener() {
  const toggleBrowserPanel = useAppStore((s) => s.toggleBrowserPanel)
  const accelerator = useAppStore((s) => s.config.shortcutPreferences?.browserPanelToggleAccelerator ?? 'CommandOrControl+B')

  /** Agent 页没有悬浮面板：Ctrl+B 直接切到右栏的浏览器 tab（本页无「收起整个」）。 */
  const openPanelOrAgentRail = useCallback(() => {
    const state = useAppStore.getState()
    // 顶层卡片窗开着：Ctrl+B 把它收回来，再按当前页面正常展开（仍是同一台浏览器）。
    if (state.browserPanelCardOpen) {
      void window.electronAPI
        .closeBrowserPanelCard({ restoreVisible: !state.browserPanelRailDockAvailable })
        .then(() => {
          if (state.browserPanelRailDockAvailable) openBrowserInAgentRail()
        })
        .catch(() => undefined)
      return
    }
    if (state.browserPanelRailDockAvailable) {
      openBrowserInAgentRail()
      return
    }
    toggleBrowserPanel()
  }, [toggleBrowserPanel])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // 连发的 repeat 会把刚打开的面板立刻收起。
      if (event.repeat) return
      if (!matchesBrowserPanelAccelerator(accelerator, event)) return
      event.preventDefault()
      event.stopPropagation()
      openPanelOrAgentRail()
    }
    // capture 阶段拦截：优先于 Monaco / 输入框，编辑时也能开合。
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [accelerator, openPanelOrAgentRail])

  // 访客面回传的组合键：键盘焦点不在宿主文档里，拿不到 keydown，只能由访客转发。
  useEffect(() => {
    const onHostShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; shiftKey?: boolean; altKey?: boolean; repeat?: boolean }>).detail
      if (!detail?.key || detail.repeat) return
      // 访客只能确认按下了 Ctrl/Cmd，所以这里按“主修饰键已按下”参与匹配。
      if (!matchesBrowserPanelAccelerator(accelerator, { key: detail.key, ctrlKey: true, shiftKey: Boolean(detail.shiftKey), altKey: Boolean(detail.altKey) })) return
      openPanelOrAgentRail()
    }
    window.addEventListener(APP_HOST_SHORTCUT_EVENT, onHostShortcut)
    return () => window.removeEventListener(APP_HOST_SHORTCUT_EVENT, onHostShortcut)
  }, [accelerator, openPanelOrAgentRail])

  return null
}

/**
 * 内置浏览器的事件回填：面板/rail 可能都没打开，但 Agent 工具仍会建标签，所以订阅放全局。
 * 访客鼠标/快捷键同样在全局落地：面板只注册自己的拖动 handler，其余交给应用级手势。
 */
function BrowserPanelGlobalListener() {
  useEffect(() => {
    const disposeState = window.electronAPI.onBrowserPanelState((state) => useAppStore.getState().applyBrowserPanelViewState(state))
    // 「聚焦」跟随：Agent 操作某个标签时，已聚焦该会话的面板自动切过去。
    const disposeActivity = window.electronAPI.onBrowserPanelAgentActivity((activity) => useAppStore.getState().applyBrowserPanelAgentActivity(activity))
    const disposeAdded = window.electronAPI.onBrowserPanelTabAdded(({ tab }) => useAppStore.getState().upsertBrowserPanelTabRecord(tab))
    // 网页标注：页面里悬停高亮的标注直接进 store；页面导航/用户退出会把标注模式关掉。
    const disposeAnnotation = window.electronAPI.onBrowserPanelAnnotation((event) => {
      const state = useAppStore.getState()
      if (event.type === 'created') state.addBrowserPanelAnnotation(event.annotation)
      else if (event.type === 'updated') state.updateBrowserPanelAnnotation(event.annotation)
      else if (event.type === 'removed') state.dropBrowserPanelAnnotation(event.tabId, event.annotationId)
      else {
        if (state.browserPanelAnnotatingTabId === event.tabId) state.setBrowserPanelAnnotatingTabId(null)
        // 页面换了：旧文档的标注已经无法在页内定位，整批清掉比留着点了没反应更清楚。
        if (event.reason === 'navigated') state.clearBrowserPanelAnnotations(event.tabId)
      }
    })
    const disposeRemoved = window.electronAPI.onBrowserPanelTabRemoved(({ tabId }) => useAppStore.getState().removeBrowserPanelTabRecord(tabId))
    // 浏览器下载：进行中按主进程节流推送进度，结束后更新终态。
    const disposeDownload = window.electronAPI.onBrowserPanelDownload((download) => useAppStore.getState().applyBrowserPanelDownload(download))
    void window.electronAPI
      .listBrowserPanelDownloads()
      .then((downloads) => useAppStore.getState().syncBrowserPanelDownloads(downloads))
      .catch(() => undefined)
    const disposeGesture = window.electronAPI.onBrowserPanelGuestGesture(({ tabId, message }) => {
      if (consumeBrowserPanelGesture(tabId, message)) return
      const zoomFactor = useAppStore.getState().browserPanelViewStates[tabId]?.zoomFactor ?? 1
      dispatchPreviewMouseGesture({ ...message, type: 'preview:mouse-gesture' } as PreviewMouseGestureMessage, getBrowserPanelGuestRect(tabId), zoomFactor)
    })
    const disposeShortcut = window.electronAPI.onBrowserPanelGuestShortcut(({ message }) => dispatchHostShortcut({ key: message.key, code: message.code, shiftKey: message.shiftKey, altKey: message.altKey, repeat: message.repeat }))
    // 顶层卡片窗开关：打开时收应用内面板让位，关闭时按原状态恢复。
    // 置顶档由主进程权威，这里顺手落盘：卡片窗没开时用快捷键切档也能记住。
    const disposeCard = window.electronAPI.onBrowserPanelCardState((event) => {
      useAppStore.getState().applyBrowserPanelCardState(event)
      writeBrowserCardPinned(event.pinned)
    })
    // 窗口真实全屏状态（浏览器面板「全屏查看」）：renderer 只镜像，不自己记状态。
    const disposeFullscreen = window.electronAPI.onWindowFullscreenState(({ isFullscreen }) => useAppStore.getState().syncBrowserPanelFullscreen(isFullscreen))
    // 卡片窗里改过标签/分组/最近访问（共享 localStorage）：回到面板时看到的是同一份。
    const disposeStorage = subscribeBrowserPanelStorage(() => useAppStore.getState().syncBrowserPanelStoreFromStorage())
    // 卡片窗矩形：启动时把 localStorage 里的值回灌给主进程（窗口创建前就能拿到），
    // 之后主进程在移动/缩放后广播回来落盘。
    const storedCardBounds = readBrowserCardBounds()
    if (storedCardBounds) void window.electronAPI.setBrowserCardStoredBounds(storedCardBounds).catch(() => undefined)
    const storedCardPinned = readBrowserCardPinned()
    if (storedCardPinned !== null) void window.electronAPI.setBrowserCardStoredPinned(storedCardPinned).catch(() => undefined)
    // 卡片窗显示状态（最大化 / 全屏查看 / 只看网页）：同样启动回灌，之后随主进程广播落盘。
    const storedCardDisplayState = readBrowserCardDisplayState()
    void window.electronAPI.setBrowserCardStoredDisplayState(storedCardDisplayState).catch(() => undefined)
    const disposeCardBounds = window.electronAPI.onBrowserPanelCardBounds((bounds) => writeBrowserCardBounds(bounds))
    const disposeCardDisplay = window.electronAPI.onBrowserPanelCardDisplayState((state) => writeBrowserCardDisplayState(state))
    // 渲染窗口重载（HMR / 崩溃恢复）后 store 是新的：重新对齐卡片状态，避免 Ctrl+B 把视图抢回来。
    void window.electronAPI
      .getBrowserPanelCardState()
      .then((state) => {
        if (state.open) useAppStore.getState().applyBrowserPanelCardState(state)
      })
      .catch(() => undefined)
    return () => {
      disposeState()
      disposeActivity()
      disposeAdded()
      disposeAnnotation()
      disposeRemoved()
      disposeDownload()
      disposeGesture()
      disposeShortcut()
      disposeCard()
      disposeFullscreen()
      disposeStorage()
      disposeCardBounds()
      disposeCardDisplay()
    }
  }, [])

  return null
}

/**
 * 独立窗是「看 Agent 干活」打开的（提示卡 / 聚焦）：该会话运行结束自动关窗取回，
 * 视图回到 rail / 应用内面板。全局快捷键等与运行无关打开的窗没有标记，不自动收回。
 */
function BrowserCardAgentAutoReturn() {
  const cardOpen = useAppStore((s) => s.browserPanelCardOpen)
  const threadId = useAppStore((s) => s.browserPanelCardAgentThreadId)
  const sessions = useAppStore((s) => s.agentRuntimeSessions)
  useEffect(() => {
    if (!cardOpen || !threadId) return
    if (isAgentThreadBusy(sessions, threadId)) return
    void window.electronAPI.closeBrowserPanelCard().catch(() => undefined)
  }, [cardOpen, threadId, sessions])
  return null
}

/** 重启后按持久化的标签重建 Agent 视图（用户标签等面板打开时再加载，避免后台白耗资源）。 */
function AgentBrowserRestoreListener() {
  const agentTabsKey = useAppStore((s) =>
    s.browserPanelTabs
      .filter((tab) => tab.owner === 'agent' && tab.url)
      .map((tab) => `${tab.id}:${tab.url}`)
      .join('|'),
  )

  useEffect(() => {
    if (!agentTabsKey) return
    for (const tab of useAppStore.getState().browserPanelTabs) {
      if (tab.owner !== 'agent' || !tab.url) continue
      void window.electronAPI.ensureBrowserPanelTab({ tabId: tab.id, url: tab.url, meta: { owner: 'agent', projectId: tab.projectId, scopeId: tab.scopeId, threadId: tab.threadId } }).catch(() => undefined)
    }
  }, [agentTabsKey])

  return null
}

function AppInit() {
  const initApp = useAppStore((s) => s.initApp)

  useEffect(() => {
    initApp()
  }, [initApp])

  return null
}

/**
 * 统一会话广播的全局入口：页面自己归约 event/snapshot，这里只维护会话目录（角标/卡片判忙）
 * 与 native 瞬时信号（压缩进度 / 重连 / 命令规则候选）。长会话快照不在这里常驻。
 */
function AgentRuntimeBroadcastListener() {
  const applyBroadcast = useAppStore((s) => s.applyAgentRuntimeBroadcast)
  const loadCustomAgents = useAppStore((s) => s.loadAgentRuntimeCustomAgents)
  const loadAgents = useAppStore((s) => s.loadAgentRuntimeAgents)

  useEffect(
    () =>
      subscribeAgentRuntimeEvents((payload) => {
        if (payload.kind === 'session-meta' || payload.kind === 'native-signal') applyBroadcast(payload)
      }),
    [applyBroadcast],
  )

  // agent_servers.json 被手改：主进程热重载描述符后通知各窗口刷新 Agent 列表。
  useEffect(
    () =>
      window.electronAPI.onAgentRuntimeAgentsChanged(() => {
        void loadCustomAgents()
        void loadAgents(true)
      }),
    [loadAgents, loadCustomAgents],
  )

  return null
}

/**
 * 主进程送来的「去处理」目标（主窗口全局 Agents 页或独立 Agents 窗口）：先收进 store，
 * 再由 Agents 页消费并切到对应项目的会话，保证页面未挂载/正在路由切换时目标不丢失。
 */
function AgentOpenThreadListener() {
  const requestAgentOpenThread = useAppStore((s) => s.requestAgentOpenThread)

  useEffect(() => window.electronAPI.onApprovalOpenThread(requestAgentOpenThread), [requestAgentOpenThread])

  return null
}

function isAgentPath(pathname: string): boolean {
  return pathname === '/agents' || /^\/project\/[^/]+\/agent\/?$/.test(pathname)
}

function approvalTarget(request: ApprovalRequest): { projectId?: string; threadId?: string } {
  if (isDemoApproval(request)) return {}
  // 外部 Agent（ACP）的审批只带 sessionRef：按会话 id 打开对应 Agent 页。
  const sessionRef = request.context?.sessionRef
  if (sessionRef) return { projectId: sessionRef.projectId ?? undefined, threadId: sessionRef.sessionId }
  return { projectId: request.context?.projectId, threadId: request.context?.threadId }
}

/** 审批/提问是否已经在当前屏幕上（对应会话的内联卡），是的话不再重复弹 toast。 */
function isApprovalVisible(request: ApprovalRequest, pathname: string, viewedThreadKey: string | null): boolean {
  if (isDemoApproval(request)) return pathname === '/agents'
  if (!isAgentPath(pathname)) return false
  const sessionRef = request.context?.sessionRef
  if (sessionRef) return viewedThreadKey === `${sessionRef.projectId ?? ''}:${sessionRef.sessionId}`
  const projectId = request.context?.projectId
  const threadId = request.context?.threadId
  if (!projectId || !threadId) return false
  return viewedThreadKey === `${projectId}:${threadId}`
}

function ApprovalEventsListener() {
  const applyApprovalEvent = useAppStore((s) => s.applyApprovalEvent)
  const loadApprovals = useAppStore((s) => s.loadApprovals)
  const viewedThreadKey = useAppStore(activeAgentRuntimeThreadKey)
  const { t } = useI18n()
  const location = useLocation()
  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const viewedThreadKeyRef = useRef(viewedThreadKey)
  viewedThreadKeyRef.current = viewedThreadKey
  const toastIdsRef = useRef(new Map<string, number>())
  const toastRequestsRef = useRef(new Map<string, ApprovalRequest>())

  useEffect(() => {
    const dismissApprovalToast = (id: string) => {
      toastRequestsRef.current.delete(id)
      const toastId = toastIdsRef.current.get(id)
      if (toastId === undefined) return
      toast.dismiss(toastId)
      toastIdsRef.current.delete(id)
    }

    void loadApprovals()
    const dispose = window.electronAPI.onApprovalEvent((event) => {
      applyApprovalEvent(event)
      if (event.kind === 'requested') {
        // 正在看的会话用内联卡；其它会话（以及不在 Agent 页时）保持常驻 toast，未确认前不消失。
        if (isApprovalVisible(event.request, pathnameRef.current, viewedThreadKeyRef.current)) return
        if (toastIdsRef.current.has(event.request.id)) return
        const command = event.request.command.length > 120 ? `${event.request.command.slice(0, 120)}…` : event.request.command
        const toastId = toast.warning(t('localAgent.approval.toastTitle'), {
          description: command,
          durationMs: 0,
          actionLabel: t('localAgent.approval.toastAction'),
          actionVariant: 'primary',
          onAction: () => {
            // 主进程把独立 Agents 窗口或主窗口送到全局 Agents 页，并带上目标会话供页面打开。
            void window.electronAPI.openApprovalTarget(approvalTarget(event.request))
          },
        })
        toastIdsRef.current.set(event.request.id, toastId)
        toastRequestsRef.current.set(event.request.id, event.request)
        return
      }
      dismissApprovalToast(event.id)
    })
    return () => {
      dispose()
      for (const toastId of toastIdsRef.current.values()) toast.dismiss(toastId)
      toastIdsRef.current.clear()
      toastRequestsRef.current.clear()
    }
  }, [applyApprovalEvent, loadApprovals, t])

  // 用户已经进到对应会话（内联卡可见）就收起常驻 toast；没确认的审批/提问仍留在卡片里。
  useEffect(() => {
    for (const [id, request] of toastRequestsRef.current) {
      if (!isApprovalVisible(request, location.pathname, viewedThreadKey)) continue
      const toastId = toastIdsRef.current.get(id)
      if (toastId !== undefined) toast.dismiss(toastId)
      toastIdsRef.current.delete(id)
      toastRequestsRef.current.delete(id)
    }
  }, [location.pathname, viewedThreadKey])

  return null
}

/**
 * 终端独立窗口需要的最小效果集：工作区水合 + 进程/清单/任务/运行时事件订阅。
 * 不包含导航、手势、抽屉等主窗口专属能力。
 */
export function TerminalWindowEffects() {
  return (
    <>
      <AppInit />
      <ProcessOutputListener />
      <TerminalInventoryListener />
      <ShellPoolListener />
      <RunTaskProgressListener />
      <RuntimeStateListener />
      <TextInputContextMenuHost />
      <TextSelectionContextMenuHost />
    </>
  )
}

export function AppGlobalEffects() {
  return (
    <>
      <AppInit />
      <ThemeSync />
      <LocaleSync />
      <ComponentGapSync />
      {/* 必须排在其它 document 捕获监听之前：Ctrl+右键手势整段序列由它独占。 */}
      <GlobalSidebarGestureHost />
      <ProcessOutputListener />
      <TerminalInventoryListener />
      <ShellPoolListener />
      <RunTaskProgressListener />
      <DockerLaunchPromptDialog />
      <TranscriptImportListener />
      <RuntimeStateListener />
      <AgentRuntimeBroadcastListener />
      <AgentOpenThreadListener />
      <ApprovalEventsListener />
      <RemotePairingToastListener />
      <TaskbarAttentionSync />
      <SessionPoller />
      <RouteHistoryRecorder />
      <WheelAxisScroll />
      <MouseGestureNavigatorOverlay />
      <GlobalHomeShortcutListener />
      <AppNavigateListener />
      <FilePreviewOpenListener />
      <ProjectRoutePreloader />
      <GlobalThemeShortcutListener />
      <TerminalCollectionShortcutListener />
      <BrowserPanelShortcutListener />
      <BrowserPanelGlobalListener />
      <BrowserCardAgentAutoReturn />
      <AgentBrowserRestoreListener />
      <GlobalProjectDropListener />
      <TextInputContextMenuHost />
      <TextSelectionContextMenuHost />
      <GlobalRecentProjectsDrawerHost />
      <RouteCatalogDialogHost />
      <GlobalTitleTooltipBridge />
      <ToastViewport />
      <ScaleChangeCapsule />
    </>
  )
}
