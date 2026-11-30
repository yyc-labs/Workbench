import { Code2, Copy, Eye, Frame, RefreshCw, RotateCcw, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { composeScene } from '../../../../domain/yscene/compose'
import { type ExpandedScene, expandSceneIncludes } from '../../../../domain/yscene/imports'
import { collectSceneResources, createSceneSourceResolver, parseSceneManifest } from '../../../../domain/yscene/parser'
import type { YSceneManifest } from '../../../../domain/yscene/schema'
import { validateInteractionElements } from '../../../../domain/yscene/semantic-validator'
import type { YSceneDiagnostic, YSceneGraph } from '../../../../domain/yscene/types'
import type { SceneFileDiagnostic } from '../../../../shared/sceneValidation/types'
import { toast } from '../../../components/ui/toast'
import { useEffectiveTheme } from '../../../hooks/useEffectiveTheme'
import { ZoomPanViewport, type ZoomPanViewportController } from '../../../components/ZoomPanViewport'
import { useI18n } from '../../../i18n'
import { useAppStore } from '../../../stores/appStore'
import { MonacoCodeEditor } from '../MonacoCodeEditor'
import { SceneInspector, type SceneInspectorTarget } from '../scene/renderer/SceneInspector'
import { SceneSvg } from '../scene/renderer/SceneSvg'
import { SceneTooltip, type SceneTooltipState } from '../scene/renderer/SceneTooltip'
import { matchSceneInteractions, resolveSceneEdgeId, resolveSceneHitTarget, sceneEdgeInstanceIds, sceneEdgeTouchesInstance, type SceneInteractionMatch, sceneHitKey, sceneRelatedInstanceIds } from '../scene/scene.interaction'
import { useSceneAutoLayout } from '../scene/useSceneAutoLayout'
import { useSceneModules } from '../scene/useSceneModules'
import { FileViewerShell } from './fileViewerShared'

/**
 * `.yscene` 场景 Viewer：清单解析 → 模块 SVG 加载 → 场景组合 → 交互动作。
 *
 * 两类失败分开处理（协议 §10）：
 * - 入口清单本身不可解析：保留上一次可用场景继续显示；首次就没有可用场景时降级为源码视图 + 错误清单。
 * - 单个模块缺失/损坏：场景照常渲染，该模块显示错误占位，其余模块不受影响。
 */

/** 失败提醒里要读模块路径，比默认 3.2s 留长一档。 */
const SCENE_FAILURE_TOAST_MS = 6500

type FileYSceneViewerProps = {
  source: string
  projectPath: string
  relativePath: string
  monacoTheme: 'vs' | 'vs-dark'
  onOpenFile?: (relativePath: string) => void
}

type SceneViewMode = 'scene' | 'source'

function dedupeDiagnostics(diagnostics: YSceneDiagnostic[]): YSceneDiagnostic[] {
  const seen = new Set<string>()
  const result: YSceneDiagnostic[] = []
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.level}:${diagnostic.code}:${diagnostic.path ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(diagnostic)
  }
  return result
}

export function FileYSceneViewer({ source, projectPath, relativePath, monacoTheme, onOpenFile }: FileYSceneViewerProps) {
  const { t } = useI18n()
  const effectiveTheme = useEffectiveTheme()
  const aiEnvironment = useAppStore((state) => state.config.aiEnvironment)
  const [mode, setMode] = useState<SceneViewMode>('scene')
  const [tooltip, setTooltip] = useState<SceneTooltipState>(null)
  const [inspector, setInspector] = useState<SceneInspectorTarget | null>(null)
  const [highlightInstanceId, setHighlightInstanceId] = useState<string | null>(null)
  const [highlightEdgeId, setHighlightEdgeId] = useState<string | null>(null)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const viewportControllerRef = useRef<ZoomPanViewportController | null>(null)
  const hoverKeyRef = useRef<string | null>(null)
  /** Last-Known-Good：清单改坏时继续显示上一次成功的场景，而不是整页塌成错误。 */
  const lastGoodRef = useRef<{ relativePath: string; graph: YSceneGraph; manifest: YSceneManifest } | null>(null)
  /** `$include` 展开结果：读片段是异步的，首帧用空场景占位而不是切到源码视图。 */
  const [expanded, setExpanded] = useState<ExpandedScene | null>(null)
  /** 主进程 application 用例（validateSceneFile）的文件级诊断：与 CLI 同实现，覆盖资源存在性。 */
  const [fileDiagnostics, setFileDiagnostics] = useState<SceneFileDiagnostic[]>([])
  const [fragmentTick, setFragmentTick] = useState(0)
  const [inspectorReloadTick, setInspectorReloadTick] = useState(0)

  const readFile = useCallback(
    async (relativePathToRead: string) => {
      const result = await window.electronAPI.readProjectFile(projectPath, relativePathToRead)
      return result.content
    },
    [projectPath],
  )

  useEffect(() => {
    let cancelled = false
    void expandSceneIncludes({ source, sceneRelativePath: relativePath, readFile }).then((next) => {
      if (!cancelled) setExpanded(next)
    })
    return () => {
      cancelled = true
    }
  }, [fragmentTick, readFile, relativePath, source])

  const parsed = useMemo(() => {
    if (!expanded) return null
    if (expanded.manifest === null) return { ok: false as const, graph: null, manifest: null, diagnostics: expanded.diagnostics, expanded }
    const result = parseSceneManifest({ manifest: expanded.manifest, sceneRelativePath: relativePath, origins: expanded.origins })
    return { ...result, diagnostics: [...expanded.diagnostics, ...result.diagnostics], expanded }
  }, [expanded, relativePath])

  // 完整文件校验（含资源存在性）走主进程 application 用例，与 yworkbench CLI 同一实现（方案 §3）。
  useEffect(() => {
    if (!parsed?.ok) {
      setFileDiagnostics([])
      return
    }
    let cancelled = false
    const root = projectPath.replace(/[/]+$/, '')
    void window.electronAPI
      .validateSceneFile({ filePath: `${root}/${relativePath}`, projectRoot: root, useWsl: aiEnvironment?.mode === 'windows-wsl' })
      .then((result) => {
        if (!cancelled) setFileDiagnostics(result.diagnostics)
      })
      .catch(() => {
        if (!cancelled) setFileDiagnostics([])
      })
    return () => {
      cancelled = true
    }
  }, [aiEnvironment?.mode, parsed?.ok, projectPath, relativePath])

  const view = useMemo(() => {
    if (!parsed) return { graph: null, manifest: null, parseDiagnostics: [] as YSceneDiagnostic[], fatal: false, stale: false, loading: true }
    if (parsed.ok && parsed.graph && parsed.manifest) {
      lastGoodRef.current = { relativePath, graph: parsed.graph, manifest: parsed.manifest }
      return { graph: parsed.graph, manifest: parsed.manifest, parseDiagnostics: parsed.diagnostics, fatal: false, stale: false, loading: false }
    }
    const previous = lastGoodRef.current
    if (previous && previous.relativePath === relativePath) {
      return { graph: previous.graph, manifest: previous.manifest, parseDiagnostics: parsed.diagnostics, fatal: false, stale: true, loading: false }
    }
    return { graph: null, manifest: null, parseDiagnostics: parsed.diagnostics, fatal: true, stale: false, loading: false }
  }, [parsed, relativePath])

  /** 场景依赖清单：解析按当前展开结果，模块/交互按实际出图的场景（陈旧时即上一次可用的那份）。 */
  const resources = useMemo(() => collectSceneResources(view.graph, relativePath, { includedFiles: expanded?.dependencies, sources: expanded ? createSceneSourceResolver(expanded.origins, relativePath) : undefined }), [expanded, relativePath, view.graph])

  /** 入口清单自身由代码页的聚焦链路负责，这里只关心被 `$include` 进来的片段。 */
  const fragmentPaths = useMemo(() => Array.from(new Set(resources.filter((resource) => resource.kind === 'include' && resource.path !== relativePath).map((resource) => resource.path))), [relativePath, resources])

  // 片段自身不在代码页的文件聚焦范围内：变化时重新展开，入口清单不用动。
  useEffect(() => {
    if (!projectPath || fragmentPaths.length === 0) return undefined
    const unsubscribe = window.electronAPI.onProjectFileExternalChange((event) => {
      if (event.projectPath !== projectPath) return
      if (!fragmentPaths.includes(event.relativePath)) return
      setFragmentTick((value) => value + 1)
    })
    return () => {
      unsubscribe?.()
    }
  }, [fragmentPaths, projectPath])

  useEffect(() => {
    if (!projectPath || fragmentPaths.length === 0) return undefined
    return window.electronAPI.watchProjectFileContents(projectPath, fragmentPaths)
  }, [fragmentPaths, projectPath])

  // 详情文档只刷正打开的那一篇：没打开就不注册监听，也不该有刷新动作。
  const openInspectorDoc = useMemo(() => {
    const documentPath = inspector?.document
    if (!documentPath) return null
    return resources.some((resource) => resource.kind === 'inspector-document' && resource.path === documentPath) ? documentPath : null
  }, [inspector?.document, resources])

  useEffect(() => {
    if (!projectPath || !openInspectorDoc) return undefined
    const unsubscribe = window.electronAPI.onProjectFileExternalChange((event) => {
      if (event.projectPath !== projectPath) return
      if (event.relativePath !== openInspectorDoc) return
      setInspectorReloadTick((value) => value + 1)
    })
    return () => {
      unsubscribe?.()
    }
  }, [openInspectorDoc, projectPath])

  useEffect(() => {
    if (!projectPath || !openInspectorDoc) return undefined
    return window.electronAPI.watchProjectFileContents(projectPath, [openInspectorDoc])
  }, [openInspectorDoc, projectPath])

  const copyCliValidateCommand = async () => {
    const root = projectPath.replace(/[/]+$/, '')
    await navigator.clipboard.writeText(`yworkbench scene validate "${root}/${relativePath}" --project "${root}" --json`)
    toast.success(t('codeWorkspace.scene.cliCheckCopy'))
  }

  const { stateByInstanceId, reloadAll, isBusy } = useSceneModules({ projectPath, graph: view.graph, resources, themeMode: effectiveTheme })
  const autoLayout = useSceneAutoLayout({ graph: view.graph, stateByInstanceId })

  const scene = useMemo(() => (autoLayout.graph ? composeScene(autoLayout.graph, stateByInstanceId) : null), [autoLayout.graph, stateByInstanceId])

  const diagnostics = useMemo(() => {
    // 自动布局失败不改变画布（仍按手动坐标），只把原因摊到诊断卡上。
    const layoutFailure: YSceneDiagnostic[] = autoLayout.error ? [{ level: 'warning', code: 'layout.auto.failed', message: autoLayout.error, path: 'scene.layout.mode' }] : []
    const fileLevel = fileDiagnostics.filter((diagnostic) => !view.parseDiagnostics.some((entry) => entry.code === diagnostic.code && entry.file === diagnostic.file && entry.message === diagnostic.message))
    if (!view.manifest) return dedupeDiagnostics([...view.parseDiagnostics, ...fileLevel, ...layoutFailure])
    const elementIdsByInstanceId = new Map<string, Set<string>>()
    for (const [instanceId, state] of stateByInstanceId) {
      if (state.status === 'ready') elementIdsByInstanceId.set(instanceId, new Set(state.asset.elementIds))
    }
    return dedupeDiagnostics([...view.parseDiagnostics, ...fileLevel, ...layoutFailure, ...validateInteractionElements({ manifest: view.manifest, elementIdsByInstanceId })])
  }, [autoLayout.error, fileDiagnostics, stateByInstanceId, view.manifest, view.parseDiagnostics])

  const errorCount = diagnostics.filter((diagnostic) => diagnostic.level === 'error').length
  const warningCount = diagnostics.length - errorCount

  // 切文件即回到干净的阅读状态：视图模式、浮层、高亮都不应跨文件残留。
  useEffect(() => {
    setMode('scene')
    setTooltip(null)
    setInspector(null)
    setHighlightInstanceId(null)
    setHighlightEdgeId(null)
    setDiagnosticsOpen(false)
    hoverKeyRef.current = null
  }, [relativePath])

  useEffect(() => {
    if (!view.fatal) return
    setMode('source')
    setDiagnosticsOpen(true)
  }, [view.fatal])

  useEffect(() => {
    setTooltip(null)
    hoverKeyRef.current = null
  }, [mode])

  const highlight = useMemo(() => {
    if (!view.graph) return null
    // 点击连线只亮这一条和它两端模块；点击模块仍按直连关系整片展开。
    if (highlightEdgeId) {
      const edge = view.graph.edges.find((entry) => entry.id === highlightEdgeId)
      if (edge) return { instanceIds: new Set(sceneEdgeInstanceIds(edge)), edgeIds: new Set<string>([edge.id]) }
    }
    if (!highlightInstanceId) return null
    const instanceIds = sceneRelatedInstanceIds(view.graph, highlightInstanceId)
    const edgeIds = new Set(view.graph.edges.filter((edge) => sceneEdgeTouchesInstance(edge, highlightInstanceId)).map((edge) => edge.id))
    return { instanceIds, edgeIds }
  }, [highlightEdgeId, highlightInstanceId, view.graph])

  const runInteraction = useCallback(
    (match: SceneInteractionMatch, event: MouseEvent | FocusEvent) => {
      // focus 事件没有指针坐标，提示锚在该元素自身中心。
      const anchor =
        'clientX' in event && typeof event.clientX === 'number'
          ? { x: event.clientX, y: event.clientY }
          : event.target instanceof Element
            ? (() => {
                const box = event.target.getBoundingClientRect()
                return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
              })()
            : { x: 0, y: 0 }
      const payload = match.interaction.payload
      switch (payload.action) {
        case 'show-tooltip':
          setTooltip({ text: payload.text, x: anchor.x, y: anchor.y })
          break
        case 'open-inspector':
          setInspector({ title: payload.title ?? null, document: payload.document ?? null, text: payload.text ?? null })
          break
        case 'navigate-to':
        case 'open-file': {
          // 解析阶段已按声明文件折算成项目相对路径，这里直接用。
          const target = payload.action === 'open-file' ? payload.file : payload.scene
          if (target) onOpenFile?.(target)
          break
        }
        case 'highlight-related': {
          const target = match.interaction.target.instanceId
          setHighlightEdgeId(null)
          setHighlightInstanceId((current) => (current === target ? null : target))
          break
        }
        default:
          break
      }
    },
    [onOpenFile],
  )

  const runEvent = useCallback(
    (graph: YSceneGraph, event: MouseEvent | FocusEvent, kind: 'click' | 'dblclick' | 'contextmenu' | 'focus') => {
      const matches = matchSceneInteractions(graph, resolveSceneHitTarget(event.target), kind)
      if (matches.length === 0) return false
      if (kind === 'contextmenu') event.preventDefault()
      for (const match of matches) runInteraction(match, event)
      return true
    },
    [runInteraction],
  )

  const handleMouseMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!view.graph) return
      const hit = resolveSceneHitTarget(event.target)
      const key = sceneHitKey(hit)
      if (key === hoverKeyRef.current) return
      hoverKeyRef.current = key
      // 移出上一个元素时先把它的提示收掉，避免浮层在场景里滞留。
      setTooltip(null)
      if (!hit) return
      for (const match of matchSceneInteractions(view.graph, hit, 'hover')) runInteraction(match, event.nativeEvent)
    },
    [runInteraction, view.graph],
  )

  const handleMouseLeave = useCallback(() => {
    hoverKeyRef.current = null
    setTooltip(null)
  }, [])

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!view.graph) return
      // 点在线上：出口桩直接跳到目标场景，普通连线只亮这一条和它两端模块，再点一次退回常态。
      const edgeId = resolveSceneEdgeId(event.target)
      if (edgeId) {
        const crossScene = scene?.edges.find((edge) => edge.id === edgeId)?.crossScene
        if (crossScene) {
          onOpenFile?.(crossScene.scenePath)
          return
        }
        setHighlightInstanceId(null)
        setHighlightEdgeId((current) => (current === edgeId ? null : edgeId))
        return
      }
      // 空白处点击用来退出关联高亮；命中带 click 交互的元素时不干扰高亮切换。
      if (!runEvent(view.graph, event.nativeEvent, 'click') && !resolveSceneHitTarget(event.target)) {
        setHighlightInstanceId(null)
        setHighlightEdgeId(null)
      }
    },
    [onOpenFile, runEvent, scene, view.graph],
  )

  const failedInstances = scene ? scene.instances.filter((instance) => instance.status === 'error') : []
  const failureCount = failedInstances.length
  // 诊断卡脚注只列真正失败的模块名，别把整个场景的模块清单抄一遍。
  const failedModuleLabels = failedInstances.map((instance) => instance.title || instance.instanceId)
  const markerId = `scene-edge-arrow-${(view.graph?.sceneId ?? 'default').replace(/[^A-Za-z0-9_-]/g, '-')}`
  const includeIssues = view.parseDiagnostics.filter((diagnostic) => diagnostic.code.startsWith('scene.include.'))
  const toastableFailure = view.stale ? 'stale' : failureCount > 0 ? 'modules' : includeIssues.length > 0 ? 'includes' : null
  // 同一份失败状态只提醒一次：修好又改坏会让签名变化，于是还能再提醒。
  const failureSignature = `${relativePath}\u0000${toastableFailure}\u0000${failedInstances
    .map((instance) => `${instance.instanceId}:${instance.failureReason}`)
    .sort()
    .join(',')}\u0000${includeIssues
    .map((diagnostic) => `${diagnostic.code}:${diagnostic.path ?? ''}`)
    .sort()
    .join(',')}`
  const notifiedRef = useRef<string | null>(null)

  // 场景级失败走全局 toast，不再占用画布上方一行横幅；toast 收起后仍可从头部诊断入口复查。
  useEffect(() => {
    if (!toastableFailure) {
      notifiedRef.current = null
      return
    }
    if (notifiedRef.current === failureSignature) return
    notifiedRef.current = failureSignature
    const showDiagnostics = () => setDiagnosticsOpen(true)
    if (view.stale) {
      toast.error(t('codeWorkspace.scene.staleHint'), { durationMs: SCENE_FAILURE_TOAST_MS, actions: [{ label: t('codeWorkspace.scene.showDiagnostics'), onAction: showDiagnostics }] })
      return
    }
    // 片段坏掉时集合会缺项，但其余场景照常渲染，要说清有几处引用没落地。
    if (toastableFailure === 'includes') {
      toast.warning(t('codeWorkspace.scene.includeFailureHint', { count: includeIssues.length }), { durationMs: SCENE_FAILURE_TOAST_MS, actions: [{ label: t('codeWorkspace.scene.showDiagnostics'), onAction: showDiagnostics }] })
      return
    }
    // toast 里报的是文件路径，用户要修的是那个缺失/损坏的 SVG，不是模块标题。
    if (toastableFailure === 'modules') {
      toast.warning(t('codeWorkspace.scene.moduleFailureHint', { count: failureCount }), {
        description: t('codeWorkspace.scene.moduleFailureNote', { modules: failedInstances.map((instance) => instance.src).join('、') }),
        durationMs: SCENE_FAILURE_TOAST_MS,
        actions: [{ label: t('codeWorkspace.scene.showDiagnostics'), onAction: showDiagnostics }],
      })
    }
  }, [failureCount, failureSignature, failedInstances, includeIssues.length, t, toastableFailure, view.stale])

  return (
    <FileViewerShell
      title={relativePath}
      actions={
        <>
          <div className="code-editor-preview-mode-group">
            <button type="button" className={`code-editor-preview-mode-btn ${mode === 'scene' ? 'is-active' : ''}`} onClick={() => setMode('scene')} title={t('codeWorkspace.scene.viewScene')}>
              <Eye className="h-3.5 w-3.5" />
              {t('codeWorkspace.scene.viewScene')}
            </button>
            <button type="button" className={`code-editor-preview-mode-btn ${mode === 'source' ? 'is-active' : ''}`} onClick={() => setMode('source')} title={t('codeWorkspace.scene.viewSource')}>
              <Code2 className="h-3.5 w-3.5" />
              {t('codeWorkspace.scene.viewSource')}
            </button>
          </div>
          {mode === 'scene' && (
            <>
              <button type="button" className="code-editor-preview-mode-btn" onClick={() => viewportControllerRef.current?.fitToContent()} title={t('codeWorkspace.scene.fit')}>
                <Frame className="h-3.5 w-3.5" />
                {t('codeWorkspace.scene.fit')}
              </button>
              <button type="button" className="code-editor-preview-mode-btn" onClick={() => viewportControllerRef.current?.resetZoom()} title={t('codeWorkspace.scene.resetZoom')}>
                <RotateCcw className="h-3.5 w-3.5" />
                {t('codeWorkspace.scene.resetZoom')}
              </button>
              <button type="button" className="code-editor-preview-mode-btn" onClick={reloadAll} title={t('codeWorkspace.scene.reloadModules')}>
                <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                {t('codeWorkspace.scene.reloadModules')}
              </button>
            </>
          )}
          {diagnostics.length > 0 && (
            <button type="button" className={`code-editor-preview-mode-btn ${diagnosticsOpen ? 'is-active' : ''}`} onClick={() => setDiagnosticsOpen((value) => !value)} title={t('codeWorkspace.scene.diagnostics')}>
              <TriangleAlert className="h-3.5 w-3.5" />
              {errorCount > 0 ? `${errorCount}` : `${warningCount}`}
            </button>
          )}
        </>
      }
    >
      {mode === 'source' ? (
        <MonacoCodeEditor filePath={relativePath} projectPath={projectPath} value={source} language="json" theme={monacoTheme} isReadOnly onChange={() => {}} onSave={() => {}} />
      ) : (
        <div className="scene-viewer-body">
          <ZoomPanViewport controllerRef={viewportControllerRef} resetKey={relativePath}>
            <div
              className="scene-canvas-wrap"
              onMouseMove={handleMouseMove}
              onMouseLeave={handleMouseLeave}
              onClick={handleClick}
              onDoubleClick={(event) => {
                if (view.graph) runEvent(view.graph, event.nativeEvent, 'dblclick')
              }}
              onContextMenu={(event) => {
                if (view.graph) runEvent(view.graph, event.nativeEvent, 'contextmenu')
              }}
              onFocus={(event) => {
                if (view.graph) runEvent(view.graph, event.nativeEvent, 'focus')
              }}
            >
              {scene && <SceneSvg scene={scene} markerId={markerId} highlightInstanceIds={highlight?.instanceIds ?? null} highlightedEdgeIds={highlight?.edgeIds ?? null} />}
            </div>
          </ZoomPanViewport>
          {view.loading && !scene && (
            <div className="scene-loading-hint">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              {t('codeWorkspace.scene.sceneLoading')}
            </div>
          )}
          {diagnosticsOpen && (
            <div className="scene-diagnostics-card">
              <div className="scene-diagnostics-head">
                <span className="scene-diagnostics-title">{t('codeWorkspace.scene.diagnosticsTitle')}</span>
                <button type="button" className="scene-diagnostics-close" onClick={() => setDiagnosticsOpen(false)} title={t('common.close')}>
                  ×
                </button>
              </div>
              <ul className="scene-diagnostics-list">
                {diagnostics.map((diagnostic, index) => (
                  <li key={`${diagnostic.code}:${diagnostic.path ?? index}`} className={`scene-diagnostic is-${diagnostic.level}`}>
                    <span className="scene-diagnostic-code">{diagnostic.code}</span>
                    <span className="scene-diagnostic-message">{diagnostic.message}</span>
                    {diagnostic.path && <span className="scene-diagnostic-path">{diagnostic.path}</span>}
                  </li>
                ))}
              </ul>
              {failureCount > 0 && <p className="scene-diagnostics-foot">{t('codeWorkspace.scene.moduleFailureNote', { modules: failedModuleLabels.join('、') })}</p>}
              <p className="scene-diagnostics-foot">
                {t('codeWorkspace.scene.cliCheckHint')}{' '}
                <button type="button" className="scene-diagnostics-close" onClick={() => void copyCliValidateCommand()} title={t('codeWorkspace.scene.cliCheckCopy')}>
                  <Copy className="h-3 w-3" />
                </button>
              </p>
            </div>
          )}
        </div>
      )}
      <SceneTooltip tooltip={mode === 'scene' ? tooltip : null} />
      <SceneInspector target={inspector} projectPath={projectPath} onOpenDocument={onOpenFile} onClose={() => setInspector(null)} reloadKey={inspectorReloadTick} />
    </FileViewerShell>
  )
}
