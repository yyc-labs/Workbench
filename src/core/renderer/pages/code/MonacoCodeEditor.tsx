import type { editor as MonacoEditor, Selection } from 'monaco-editor'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { TranscriptFileReference } from '../../../shared/types'
import { showScaleChange } from '../../components/ScaleChangeCapsule'
import { useCtrlWheelFontSize } from '../../hooks/useCtrlWheelFontSize'
import { MONO_FONT_STACK } from '../../lib/fonts'
import { getMonacoOverflowWidgetsContainer, installMonacoFindWidgetHoverGuard, type MonacoThemeName, syncMonacoOverflowWidgetsTheme } from '../../lib/monacoEnvironment'
import { MONACO_EDITOR_FONT_SIZE_EVENT, monacoLineHeightForFontSize, readMonacoEditorFontSizePreference, writeMonacoEditorFontSizePreference } from '../../lib/monacoFontPreference'
import { loadMonacoEditorModule } from '../../lib/monacoPreload'
import type { RunAction } from '../../lib/runActions/types'
import { ensureTextmateForLanguage, isTextmateLanguageInstalled, syncTextmateTheme } from '../../lib/textmate/textmate.monaco'
import { collectRelativeImportBindings, type RelativeImportBinding, resolveRelativeImportDefinition } from './code.definitionFallback'
import { extractRelativeImportRanges, resolveFilePathFromModelUri, resolveImportCandidatePaths, resolveImportTarget } from './code.importLink'
import { MonacoCodeEditorFindBar } from './MonacoCodeEditorFindBar'
import { MonacoEditorContextMenu } from './MonacoEditorContextMenu'
import { acquireMonacoModelCacheKey, createMonacoModelUri, getMonacoViewState, getOrCreateMonacoModel, releaseMonacoModelCacheKey, saveMonacoViewState, toMonacoModelCacheKey } from './monacoModelCache'
import { TranscriptReferenceHoverCard } from './TranscriptReferenceHoverCard'
import { useMonacoRunCodeLens } from './useMonacoRunCodeLens'
import { useMonacoSearchWidget } from './useMonacoSearchWidget'
import { useMonacoTranscriptGutter } from './useMonacoTranscriptGutter'

export interface MonacoEditorScrollState {
  firstVisibleLine: number
  scrollTop: number
  scrollHeight: number
  viewportHeight: number
}

export interface MonacoCodeEditorHandle {
  getScrollState: () => MonacoEditorScrollState | null
  getPosition: () => { lineNumber: number; column: number } | null
  /** 编辑器当前实际绑定的文件路径（切模型后即更新）；调用方据此判断 reveal 是否会作用到目标文件。 */
  getActiveFilePath: () => string | null
  setScrollTop: (scrollTop: number) => void
  setScrollTopForLine: (lineNumber: number) => void
  revealPosition: (lineNumber: number, column?: number) => void
  highlightLine: (lineNumber: number, endLine?: number) => void
  openSearch: (mode?: 'find' | 'replace') => void
}

interface PendingRevealPosition {
  lineNumber: number
  column: number
  modelKey: string
}

interface PendingHighlightLine {
  lineNumber: number
  endLine?: number
  modelKey: string
}

interface MonacoCodeEditorProps {
  value: string
  language: string
  theme: MonacoThemeName
  filePath: string | null
  projectPath?: string | null
  /** 工作区复用面板传入的实例隔离标识：同一文件在多实例各自持有独立 model（撤销栈/视图状态不串台）。 */
  modelNamespace?: string
  isReadOnly?: boolean
  onChange: (value: string) => void
  onOpenFile?: (relativePath: string) => void
  /** Ctrl/Cmd+点击导入变量时打开目标文件并定位到符号行；内置 TS 无法解析未加载文件时的回退。 */
  onOpenFileAtLine?: (relativePath: string, lineNumber: number, column: number) => void
  onPasteImage?: (file: File | null, clipboardEvent?: ClipboardEvent) => Promise<string | null>
  onSave: () => void
  onFocusSearch?: () => void
  /** Ctrl+↑/↓ 命中间快捷跳转（全局搜索场景）；返回 false 表示不拦截、交还默认处理。 */
  onQuickMatchJump?: (direction: 'next' | 'previous') => boolean
  onScrollStateChange?: (state: MonacoEditorScrollState) => void
  onCursorPositionChange?: (position: { lineNumber: number; column: number }) => void
  /** Ctrl + 右键时上抛坐标，由外层打开项目级通用右键卡片；不传时 Ctrl + 右键仍打开编辑器菜单。 */
  onRequestProjectContextMenu?: (x: number, y: number) => void
  /** 转录文件引用：在行号右侧渲染 gutter 标记，点击打开转录内容抽屉。 */
  transcriptReferences?: TranscriptFileReference[]
  onOpenTranscriptReference?: (item: TranscriptFileReference) => void
  /** 编辑器快捷运行（19 号计划）：行级 CodeLens 动作与执行回调。 */
  runCodeLens?: { actions: RunAction[]; onRunAction: (action: RunAction) => void }
}

const EMPTY_TRANSCRIPT_FILE_REFERENCES: TranscriptFileReference[] = []

const REVEAL_HIGHLIGHT_DURATION_MS = 2200

// Languages with built-in Monaco formatters (json/css/html/ts 及变体)。
// jsonc / json5 走独立语言 id 承载注释语法，但 Monaco 的 JSON 格式器只注册在 json 上，不能列入。
const FORMATTABLE_LANGUAGES = new Set(['json', 'css', 'scss', 'less', 'html', 'handlebars', 'razor', 'typescript', 'javascript', 'typescriptreact', 'javascriptreact'])

const CODE_OPEN_SCHEME = 'codeopen'

let importLinkSupportInstalled = false
let activeImportLinkProjectPath: string | null = null
let activeImportLinkOpenHandler: ((relativePath: string) => void) | null = null

function parseCodeOpenQuery(query: string): { from: string; importPath: string } | null {
  const params = new URLSearchParams(query)
  const from = params.get('from')
  const importPath = params.get('import')
  if (!from || !importPath) return null
  return { from, importPath }
}

function ensureImportLinkSupport(monaco: typeof import('monaco-editor')): void {
  if (importLinkSupportInstalled) return
  importLinkSupportInstalled = true

  monaco.languages.registerLinkProvider('*', {
    provideLinks(model) {
      const projectPath = activeImportLinkProjectPath
      if (!projectPath) return { links: [] }
      const currentFilePath = resolveFilePathFromModelUri(model.uri, activeImportLinkProjectPath)
      if (!currentFilePath) return { links: [] }

      const links: import('monaco-editor').languages.ILink[] = []
      const lineCount = model.getLineCount()
      for (let lineNumber = 1; lineNumber <= lineCount; lineNumber += 1) {
        const lineText = model.getLineContent(lineNumber)
        for (const match of extractRelativeImportRanges(lineText)) {
          const target = resolveImportTarget(currentFilePath, match.importPath)
          links.push({
            range: {
              startLineNumber: lineNumber,
              startColumn: match.startColumn,
              endLineNumber: lineNumber,
              endColumn: match.endColumn,
            },
            url: `${CODE_OPEN_SCHEME}://open?from=${encodeURIComponent(currentFilePath)}&import=${encodeURIComponent(match.importPath)}`,
            tooltip: target,
          })
        }
      }
      return { links }
    },
  })

  monaco.editor.registerLinkOpener({
    open: async (resource) => {
      if (resource.scheme !== CODE_OPEN_SCHEME) return false
      const handler = activeImportLinkOpenHandler
      const projectPath = activeImportLinkProjectPath
      if (!handler || !projectPath) return false

      const query = parseCodeOpenQuery(resource.query)
      if (!query) return false

      const candidates = resolveImportCandidatePaths(query.from, query.importPath)
      for (const candidate of candidates) {
        try {
          await window.electronAPI.statProjectFile(projectPath, candidate)
          handler(candidate)
          return true
        } catch {
          // 尝试下一个候选后缀
        }
      }
      return false
    },
  })
}

// Ctrl+点击定义的回退：内置 TS worker 只认识已创建 Model 的文件，冷文件跨文件定义无法解析。
// 这里不引入全量语言服务，仅对「相对路径 import 的本地标识符」解析目标文件并文本定位声明行。
const DEFINITION_FALLBACK_LANGUAGES = ['typescript', 'javascript', 'typescriptreact', 'javascriptreact']

let definitionFallbackSupportInstalled = false
let activeDefinitionProjectPath: string | null = null
let activeDefinitionOpenHandler: ((relativePath: string, lineNumber: number, column: number) => void) | null = null

const modelImportBindingsCache = new WeakMap<MonacoEditor.ITextModel, { versionId: number; bindings: Map<string, RelativeImportBinding> }>()

function readModelImportBindings(model: MonacoEditor.ITextModel): Map<string, RelativeImportBinding> {
  const cached = modelImportBindingsCache.get(model)
  if (cached && cached.versionId === model.getVersionId()) return cached.bindings
  const bindings = collectRelativeImportBindings(model.getValue())
  modelImportBindingsCache.set(model, { versionId: model.getVersionId(), bindings })
  return bindings
}

function resolveRelativeImportTarget(binding: RelativeImportBinding, projectPath: string, currentFilePath: string) {
  return resolveRelativeImportDefinition({
    binding,
    currentFilePath,
    statFile: (relativePath) => window.electronAPI.statProjectFile(projectPath, relativePath),
    readTextFile: async (relativePath) => {
      const result = await window.electronAPI.readProjectFile(projectPath, relativePath)
      return result.encoding === 'utf-8' ? result.content : null
    },
  })
}

function ensureDefinitionFallbackSupport(monaco: typeof import('monaco-editor')): void {
  if (definitionFallbackSupportInstalled) return
  definitionFallbackSupportInstalled = true

  monaco.languages.registerDefinitionProvider(DEFINITION_FALLBACK_LANGUAGES, {
    provideDefinition: async (model, position, token) => {
      const projectPath = activeDefinitionProjectPath
      if (!projectPath) return null
      const currentFilePath = resolveFilePathFromModelUri(model.uri, projectPath)
      if (!currentFilePath) return null
      const word = model.getWordAtPosition(position)
      if (!word?.word) return null

      const binding = readModelImportBindings(model).get(word.word)
      if (!binding) return null

      const target = await resolveRelativeImportTarget(binding, projectPath, currentFilePath)
      if (!target || token.isCancellationRequested) return null

      // 目标文件已有 Model 时内置 TS worker 能给出精确位置；这里让位，避免重复结果触发 peek 面板。
      const targetUri = monaco.Uri.parse(createMonacoModelUri(projectPath, target.relativePath))
      if (monaco.editor.getModel(targetUri)) return null

      const symbolLength = binding.importedName === 'default' || binding.importedName === '*' ? 1 : binding.importedName.length
      return {
        uri: targetUri,
        range: {
          startLineNumber: target.lineNumber,
          startColumn: target.column,
          endLineNumber: target.lineNumber,
          endColumn: target.column + symbolLength,
        },
      }
    },
  })

  // 内置 TS worker 与自定义 DefinitionProvider 都通过 editorOpener 打开跨文件位置；
  // 项目编辑器是单一 Model 实例，默认实现无法切换文件，这里统一交给面板的「打开并定位」。
  monaco.editor.registerEditorOpener({
    openCodeEditor: (source, resource, selectionOrPosition) => {
      if (resource.scheme !== 'file') return false
      const handler = activeDefinitionOpenHandler
      const projectPath = activeDefinitionProjectPath
      if (!handler || !projectPath) return false
      // 同一 Model 内的跳转交给编辑器默认处理。
      if (source?.getModel()?.uri.toString() === resource.toString()) return false
      const relativePath = resolveFilePathFromModelUri(resource, projectPath)
      if (!relativePath) return false

      let lineNumber = 1
      let column = 1
      if (selectionOrPosition) {
        if ('startLineNumber' in selectionOrPosition) {
          lineNumber = selectionOrPosition.startLineNumber
          column = selectionOrPosition.startColumn
        } else {
          lineNumber = selectionOrPosition.lineNumber
          column = selectionOrPosition.column
        }
      }
      handler(relativePath, lineNumber, column)
      return true
    },
  })
}

interface EditorContextMenuSnapshot {
  x: number
  y: number
  selection: Selection | null
  isReadOnly: boolean
  canComment: boolean
  canFormat: boolean
  currentLineNumber: number
}

export const MonacoCodeEditor = forwardRef<MonacoCodeEditorHandle, MonacoCodeEditorProps>(function MonacoCodeEditor(
  { value, language, theme, filePath, projectPath, modelNamespace, isReadOnly = false, onChange, onOpenFile, onOpenFileAtLine, onPasteImage, onSave, onFocusSearch, onQuickMatchJump, onScrollStateChange, onCursorPositionChange, onRequestProjectContextMenu, transcriptReferences, onOpenTranscriptReference, runCodeLens },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  // Monaco 代码编辑器自带 Ctrl/Cmd+滚轮字号缩放；外层页面若已声明目标会被捕获阶段先拦下，不会重复步进。
  useCtrlWheelFontSize(containerRef, { monacoEditor: true })
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null)
  const monacoRef = useRef<typeof import('monaco-editor') | null>(null)
  const modelRef = useRef<MonacoEditor.ITextModel | null>(null)
  // 模块级缓存持有的 Model 引用计数 key；卸载时只释放计数，Model 保留以维持撤销栈。
  const acquiredModelKeysRef = useRef<Set<string>>(new Set())
  // 无文件路径的临时 Model 不入模块缓存，由本实例持有并在卸载时 dispose。
  const localModelsRef = useRef<MonacoEditor.ITextModel[]>([])
  const filePathRef = useRef(filePath)
  const projectPathRef = useRef(projectPath)
  // 编辑器当前实际绑定的文件（与 activeModelKeyRef 同步更新）：reveal 前置校验用，
  // 避免 reveal 作用到尚未切换掉的旧 model 上、随后被 setModel 冲掉。
  const activeFilePathRef = useRef<string | null>(filePath)
  const activeModelKeyRef = useRef(toMonacoModelCacheKey(projectPath, filePath, modelNamespace))
  const pendingRevealRef = useRef<PendingRevealPosition | null>(null)
  const pendingHighlightLineRef = useRef<PendingHighlightLine | null>(null)
  const revealHighlightDecorationsRef = useRef<string[]>([])
  const revealHighlightClearTimerRef = useRef<number | null>(null)
  const syncGuardRef = useRef(false)
  // 记录本组件通过 onChange 上报给父级的最新内容。
  // value effect 利用此 ref 判断"父级回传的值是否只是自身编辑的往返"，
  // 避免在 React 批处理延迟窗口内误触 setValue 清撤销栈。
  const lastSelfEmittedValueRef = useRef<string>(value)
  // setup 是异步的：期间父级 value/filePath 可能已更新，用最新值初始化缓存 Model 并在 setup 后触发一次对账。
  const latestValueRef = useRef(value)
  latestValueRef.current = value
  const [monacoReady, setMonacoReady] = useState(false)
  const onSaveRef = useRef(onSave)
  const onPasteImageRef = useRef(onPasteImage)
  const onRequestProjectContextMenuRef = useRef(onRequestProjectContextMenu)
  const onFocusSearchRef = useRef(onFocusSearch)
  const onQuickMatchJumpRef = useRef(onQuickMatchJump)
  const onScrollStateChangeRef = useRef(onScrollStateChange)
  const onCursorPositionChangeRef = useRef(onCursorPositionChange)
  const onOpenTranscriptReferenceRef = useRef(onOpenTranscriptReference)
  filePathRef.current = filePath
  projectPathRef.current = projectPath

  const acquireModelCacheKey = (key: string) => {
    if (acquiredModelKeysRef.current.has(key)) return
    acquiredModelKeysRef.current.add(key)
    acquireMonacoModelCacheKey(key)
  }

  const releaseModelCacheKey = (key: string) => {
    if (!acquiredModelKeysRef.current.delete(key)) return
    releaseMonacoModelCacheKey(key)
  }
  const {
    activeSearchMatchIndex,
    closeSearchPanel,
    cycleSearchHistory,
    goToNextMatch,
    goToPreviousMatch,
    handleEditorCursorSelectionChange,
    openSearchPanel,
    replaceAllMatches,
    replaceCurrentMatch,
    replaceQuery,
    searchCaseSensitive,
    searchInputRef,
    searchMatchCount,
    searchMode,
    searchQuery,
    searchRegex,
    searchVisible,
    searchWholeWord,
    setReplaceQuery,
    setSearchCaseSensitive,
    setSearchMode,
    setSearchQuery,
    setSearchRegex,
    setSearchWholeWord,
  } = useMonacoSearchWidget({ editorRef })

  const transcriptGutter = useMonacoTranscriptGutter({
    editorRef,
    monacoRef,
    references: transcriptReferences ?? EMPTY_TRANSCRIPT_FILE_REFERENCES,
    onOpenReference: (item) => onOpenTranscriptReferenceRef.current?.(item),
  })

  // 编辑器快捷运行（19 号计划 §2.2 方式 B 回退：CodeLens）。配置经 ref 传递，避免闭包过期。
  const runCodeLensRef = useRef(runCodeLens)
  runCodeLensRef.current = runCodeLens
  const runCodeLensController = useMonacoRunCodeLens({
    editorRef,
    monacoRef,
    actions: runCodeLens?.actions ?? [],
    projectPath,
    onRunAction: (action) => runCodeLensRef.current?.onRunAction(action),
  })

  const [activeTheme, setActiveTheme] = useState<MonacoThemeName>(theme)
  const activeThemeRef = useRef(activeTheme)
  // 字号偏好存 localStorage（见 monacoFontPreference.ts），跨会话生效于所有代码编辑器。
  const [fontSize, setFontSize] = useState(() => readMonacoEditorFontSizePreference())
  const fontSizeRef = useRef(fontSize)
  fontSizeRef.current = fontSize
  const [editorContextMenu, setEditorContextMenu] = useState<EditorContextMenuSnapshot | null>(null)

  const handleFontSizeChange = (nextFontSize: number) => {
    setFontSize(nextFontSize)
    showScaleChange({ kind: 'font', editor: nextFontSize })
  }

  const runEditorContextMenuAction = (actionId: string) => {
    const editor = editorRef.current
    editor?.trigger('editor-context-menu', actionId, null)
    editor?.focus()
    setEditorContextMenu(null)
  }

  const handleThemeChange = (nextTheme: MonacoThemeName) => {
    setActiveTheme(nextTheme)
  }

  // 右键菜单"跳转到行"：revealPositionInEditor 内部会把行号钳制到 [1, 最后一行]。
  const runGoToLine = (lineNumber: number) => {
    const editor = editorRef.current
    if (!editor) return
    revealPositionInEditor(editor, lineNumber, 1)
    highlightLineInEditor(editor, lineNumber)
  }

  useEffect(() => {
    activeImportLinkProjectPath = projectPath ?? null
    activeImportLinkOpenHandler = onOpenFile ?? null
    activeDefinitionProjectPath = projectPath ?? null
    activeDefinitionOpenHandler = onOpenFileAtLine ?? null
    return () => {
      activeImportLinkProjectPath = null
      activeImportLinkOpenHandler = null
      activeDefinitionProjectPath = null
      activeDefinitionOpenHandler = null
    }
  }, [projectPath, onOpenFile, onOpenFileAtLine])

  const revealPositionInEditor = (editor: MonacoEditor.IStandaloneCodeEditor, lineNumber: number, column = 1) => {
    const model = editor.getModel()
    if (!model) return false

    const safeLine = Math.min(Math.max(1, Math.floor(lineNumber)), model.getLineCount())
    const safeColumn = Math.min(Math.max(1, Math.floor(column)), model.getLineMaxColumn(safeLine))
    editor.setPosition({ lineNumber: safeLine, column: safeColumn })
    editor.revealPositionInCenter({ lineNumber: safeLine, column: safeColumn })
    editor.focus()
    return true
  }

  const clearRevealHighlight = () => {
    if (revealHighlightClearTimerRef.current != null) {
      window.clearTimeout(revealHighlightClearTimerRef.current)
      revealHighlightClearTimerRef.current = null
    }

    const editor = editorRef.current
    if (!editor || revealHighlightDecorationsRef.current.length <= 0) {
      revealHighlightDecorationsRef.current = []
      return
    }

    revealHighlightDecorationsRef.current = editor.deltaDecorations(revealHighlightDecorationsRef.current, [])
  }

  const highlightLineInEditor = (editor: MonacoEditor.IStandaloneCodeEditor, lineNumber: number, endLine?: number) => {
    const monaco = monacoRef.current
    const model = editor.getModel()
    if (!monaco || !model) return false

    const safeLine = Math.min(Math.max(1, Math.floor(lineNumber)), model.getLineCount())
    const rawEndLine = endLine != null ? Math.floor(endLine) : safeLine
    const safeEndLine = Math.min(Math.max(safeLine, rawEndLine), model.getLineCount())
    revealHighlightDecorationsRef.current = editor.deltaDecorations(revealHighlightDecorationsRef.current, [
      {
        range: new monaco.Range(safeLine, 1, safeEndLine, model.getLineMaxColumn(safeEndLine)),
        options: {
          isWholeLine: true,
          className: 'monaco-code-editor-reveal-line',
          linesDecorationsClassName: 'monaco-code-editor-reveal-line-gutter',
          lineNumberClassName: 'monaco-code-editor-reveal-line-number',
        },
      },
    ])

    if (revealHighlightClearTimerRef.current != null) {
      window.clearTimeout(revealHighlightClearTimerRef.current)
    }
    revealHighlightClearTimerRef.current = window.setTimeout(() => {
      clearRevealHighlight()
    }, REVEAL_HIGHLIGHT_DURATION_MS)

    return true
  }

  const flushPendingReveal = () => {
    const editor = editorRef.current
    if (!editor) return

    const pendingReveal = pendingRevealRef.current
    if (pendingReveal && activeModelKeyRef.current === pendingReveal.modelKey) {
      if (revealPositionInEditor(editor, pendingReveal.lineNumber, pendingReveal.column)) {
        pendingRevealRef.current = null
      }
    }

    const pendingHighlight = pendingHighlightLineRef.current
    if (pendingHighlight && activeModelKeyRef.current === pendingHighlight.modelKey) {
      if (highlightLineInEditor(editor, pendingHighlight.lineNumber, pendingHighlight.endLine)) {
        pendingHighlightLineRef.current = null
      }
    }
  }

  useEffect(() => {
    onSaveRef.current = onSave
  }, [onSave])

  useEffect(() => {
    onQuickMatchJumpRef.current = onQuickMatchJump
  }, [onQuickMatchJump])

  useEffect(() => {
    onPasteImageRef.current = onPasteImage
  }, [onPasteImage])

  useEffect(() => {
    onRequestProjectContextMenuRef.current = onRequestProjectContextMenu
  }, [onRequestProjectContextMenu])

  useEffect(() => {
    onFocusSearchRef.current = onFocusSearch
  }, [onFocusSearch])

  useEffect(() => {
    onScrollStateChangeRef.current = onScrollStateChange
  }, [onScrollStateChange])

  useEffect(() => {
    onCursorPositionChangeRef.current = onCursorPositionChange
  }, [onCursorPositionChange])

  useEffect(() => {
    onOpenTranscriptReferenceRef.current = onOpenTranscriptReference
  }, [onOpenTranscriptReference])

  useImperativeHandle(
    ref,
    () => ({
      getScrollState: () => {
        const editor = editorRef.current
        if (!editor) return null
        const layout = editor.getLayoutInfo()
        return {
          firstVisibleLine: editor.getVisibleRanges()[0]?.startLineNumber ?? 1,
          scrollTop: editor.getScrollTop(),
          scrollHeight: editor.getScrollHeight(),
          viewportHeight: Math.max(1, layout.height - layout.horizontalScrollbarHeight),
        }
      },
      getPosition: () => {
        const position = editorRef.current?.getPosition()
        return position ? { lineNumber: position.lineNumber, column: position.column } : null
      },
      getActiveFilePath: () => activeFilePathRef.current,
      setScrollTop: (scrollTop: number) => {
        const editor = editorRef.current
        if (!editor) return
        editor.setScrollTop(Math.max(0, scrollTop))
      },
      setScrollTopForLine: (lineNumber: number) => {
        const editor = editorRef.current
        const model = editor?.getModel()
        if (!editor || !model) return
        const safeLine = Math.min(Math.max(1, Math.floor(lineNumber)), model.getLineCount())
        editor.setScrollTop(Math.max(0, editor.getTopForLineNumber(safeLine)))
      },
      revealPosition: (lineNumber: number, column = 1) => {
        pendingRevealRef.current = {
          lineNumber,
          column,
          modelKey: toMonacoModelCacheKey(projectPathRef.current, filePathRef.current, modelNamespace),
        }
        flushPendingReveal()
      },
      highlightLine: (lineNumber: number, endLine?: number) => {
        pendingHighlightLineRef.current = {
          lineNumber,
          endLine,
          modelKey: toMonacoModelCacheKey(projectPathRef.current, filePathRef.current, modelNamespace),
        }
        flushPendingReveal()
      },
      openSearch: (mode = 'find') => {
        openSearchPanel(mode)
      },
    }),
    [],
  )

  useEffect(() => {
    let disposed = false

    const setup = async () => {
      const container = containerRef.current
      if (!container) return
      const removeFindWidgetHoverGuard = installMonacoFindWidgetHoverGuard(container)

      const monaco = await loadMonacoEditorModule()
      if (disposed) return

      monacoRef.current = monaco
      ensureImportLinkSupport(monaco)
      ensureDefinitionFallbackSupport(monaco)
      await syncTextmateTheme(monaco, activeThemeRef.current)
      await ensureTextmateForLanguage(monaco, language)
      if (disposed) return

      const initialKey = toMonacoModelCacheKey(projectPath, filePath, modelNamespace)
      const setupValue = latestValueRef.current
      const createdLease = getOrCreateMonacoModel(monaco, projectPath, filePath, setupValue, language, modelNamespace)
      const model = createdLease.model
      // 缓存 Model 可能停留在外部上次修改后的旧内容：以 setup 完成时的权威 value 对齐，
      // 并把基线设为 Model 真实内容，使 setup 后的同步 effect 能正确识别差异。
      if (model.getValue() !== setupValue) {
        syncGuardRef.current = true
        model.setValue(setupValue)
        syncGuardRef.current = false
      }
      lastSelfEmittedValueRef.current = model.getValue()
      modelRef.current = model
      if (createdLease.cached) {
        acquireModelCacheKey(initialKey)
      } else {
        localModelsRef.current.push(model)
      }

      const editor = monaco.editor.create(container, {
        model,
        automaticLayout: true,
        fixedOverflowWidgets: true,
        overflowWidgetsDomNode: getMonacoOverflowWidgetsContainer(),
        minimap: { enabled: false },
        fontFamily: MONO_FONT_STACK,
        fontSize: fontSizeRef.current,
        lineHeight: monacoLineHeightForFontSize(fontSizeRef.current),
        // CodeLens 与代码同字体、小两号：保持度量统一且不与正文抢视觉（19 号计划 UI）。
        codeLensFontFamily: MONO_FONT_STACK,
        codeLensFontSize: Math.max(10, fontSizeRef.current - 2),
        tabSize: 2,
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        disableMonospaceOptimizations: true,
        allowVariableFonts: false,
        fontLigatures: false,
        fontWeight: '400',
        renderWhitespace: 'selection',
        bracketPairColorization: { enabled: true },
        cursorStyle: 'line',
        cursorWidth: 2,
        overtypeCursorStyle: 'line',
        overtypeOnPaste: false,
        matchBrackets: 'near',
        roundedSelection: false,
        contextmenu: false,
        padding: { top: 14, bottom: 14 },
        readOnly: isReadOnly,
        theme: activeThemeRef.current,
      })
      syncMonacoOverflowWidgetsTheme(activeThemeRef.current)
      editorRef.current = editor
      transcriptGutter.syncEditorInstance(editor)
      runCodeLensController.syncEditorInstance(editor)
      activeModelKeyRef.current = initialKey
      activeFilePathRef.current = filePath
      // 恢复本会话存档的视图状态（光标/滚动/选区/折叠）；有存档才 focus，首次打开不抢焦点。
      const savedViewState = getMonacoViewState(initialKey)
      if (savedViewState) {
        editor.restoreViewState(savedViewState)
        editor.focus()
      }
      flushPendingReveal()

      // Ctrl+点击「相对导入标识符」的冷文件兜底：内置 TS worker 只能跳到已创建 Model 的文件，
      // 未被加载的目标会让内置定义动作只返回同文件导入声明，从而弹出 peek/无结果弹层却跳不到目标。
      // 这里在捕获阶段判定「目标文件尚无 Model」后接管：拦下 mousedown 阻止内置定义手势，
      // 在 mouseup 时直接打开并定位。目标已加载时保持内置定义跳转不变。
      let pendingColdDefinitionClick: { projectPath: string; currentFilePath: string; binding: RelativeImportBinding } | null = null

      const detectColdDefinitionClick = (event: MouseEvent) => {
        if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return null
        const projectPath = activeDefinitionProjectPath
        if (!projectPath) return null
        const activeModel = editor.getModel()
        if (!activeModel) return null
        const position = editor.getTargetAtClientPoint(event.clientX, event.clientY)?.position
        if (!position) return null
        const word = activeModel.getWordAtPosition(position)
        if (!word?.word) return null
        const currentFilePath = resolveFilePathFromModelUri(activeModel.uri, projectPath)
        if (!currentFilePath) return null
        const binding = readModelImportBindings(activeModel).get(word.word)
        if (!binding) return null
        // 任一候选路径已有 Model 时，内置 TS worker 可精确跳转，不重复接管。
        const hasLoadedCandidate = resolveImportCandidatePaths(currentFilePath, binding.importPath).some((candidate) => monaco.editor.getModel(monaco.Uri.parse(createMonacoModelUri(projectPath, candidate))))
        if (hasLoadedCandidate) return null
        return { projectPath, currentFilePath, binding }
      }

      const handleDefinitionMouseDown = (event: MouseEvent) => {
        const pending = detectColdDefinitionClick(event)
        if (!pending) return
        // 阻断 Monaco 自身的定义手势：否则 mouseup 会触发内置定义动作并弹出 peek/无结果提示。
        event.preventDefault()
        event.stopPropagation()
        pendingColdDefinitionClick = pending
      }

      const handleDefinitionMouseUp = (event: MouseEvent) => {
        const pending = pendingColdDefinitionClick
        pendingColdDefinitionClick = null
        const openHandler = activeDefinitionOpenHandler
        if (!pending || !openHandler) return
        if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return

        void resolveRelativeImportTarget(pending.binding, pending.projectPath, pending.currentFilePath)
          .then((target) => {
            if (!target) return
            if (monaco.editor.getModel(monaco.Uri.parse(createMonacoModelUri(pending.projectPath, target.relativePath)))) return
            openHandler(target.relativePath, target.lineNumber, target.column)
          })
          .catch(() => {
            // 兜底失败时保持默认行为，不额外提示。
          })
      }

      container.addEventListener('mousedown', handleDefinitionMouseDown, true)
      container.addEventListener('mouseup', handleDefinitionMouseUp, true)

      const handleCaptureKeyDown = (event: KeyboardEvent) => {
        const hasPrimaryModifier = event.ctrlKey || event.metaKey
        if (!hasPrimaryModifier) return
        const key = event.key.toLowerCase()
        const isSearchShortcut = key === 'f' || event.code === 'KeyF'
        if (!isSearchShortcut) {
          const isReplaceShortcut = (key === 'h' || event.code === 'KeyH') && !event.shiftKey && !event.altKey
          if (isReplaceShortcut) {
            event.preventDefault()
            event.stopPropagation()
            event.stopImmediatePropagation()
            openSearchPanel('replace')
            return
          }
          // Ctrl+↑/↓：搜索结果命中间快捷跳转；面板返回 false（无搜索结果等）时不拦截，交还默认处理。
          const isQuickMatchJump = (key === 'arrowup' || key === 'arrowdown') && !event.shiftKey && !event.altKey
          if (isQuickMatchJump) {
            const handled = onQuickMatchJumpRef.current?.(key === 'arrowdown' ? 'next' : 'previous') ?? false
            if (handled) {
              event.preventDefault()
              event.stopPropagation()
              event.stopImmediatePropagation()
            }
          }
          return
        }

        const isWorkspaceSearchShortcut = event.shiftKey || event.altKey
        if (isWorkspaceSearchShortcut) {
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation()
          onFocusSearchRef.current?.()
          return
        }

        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        openSearchPanel('find', { prefillFromSelection: true })
      }
      container.addEventListener('keydown', handleCaptureKeyDown, true)

      const handleCapturePaste = (event: ClipboardEvent) => {
        const pasteImage = onPasteImageRef.current
        const clipboardData = event.clipboardData
        const items = clipboardData?.items
        if (!pasteImage || !items || items.length <= 0) return
        if (editor.getOption(monaco.editor.EditorOption.readOnly)) return

        let imageFile: File | null = null
        for (const item of items) {
          if (!item.type.startsWith('image/')) continue
          imageFile = item.getAsFile()
          if (imageFile) break
        }

        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()

        const selection = editor.getSelection()
        const fallbackPosition = editor.getPosition()
        const insertRange = selection ?? (fallbackPosition ? new monaco.Range(fallbackPosition.lineNumber, fallbackPosition.column, fallbackPosition.lineNumber, fallbackPosition.column) : null)
        if (!insertRange) return

        void pasteImage(imageFile, event)
          .then((markdownText) => {
            if (!markdownText) return
            const text = `${markdownText}\n`
            const nextPosition = insertRange.getEndPosition()

            editor.pushUndoStop()
            editor.executeEdits('paste-image', [
              {
                range: insertRange,
                text,
                forceMoveMarkers: true,
              },
            ])
            editor.pushUndoStop()
            editor.setPosition({
              lineNumber: nextPosition.lineNumber + 1,
              column: 1,
            })
            const positionAfterInsert = editor.getPosition()
            if (positionAfterInsert) {
              editor.revealPositionInCenter(positionAfterInsert)
            }
          })
          .catch(() => {
            // Keep default silent behavior when image paste handling fails.
          })
      }
      container.addEventListener('paste', handleCapturePaste, true)

      // setup 异步完成后触发同步 effect 再跑一次：覆盖 setup 期间父级 value/filePath 已变化的情况。
      if (!disposed) setMonacoReady(true)

      editor.onDidChangeModelContent(() => {
        if (syncGuardRef.current) return
        const latest = editor.getValue()
        lastSelfEmittedValueRef.current = latest
        onChange(latest)
      })

      editor.onDidScrollChange(() => {
        const cb = onScrollStateChangeRef.current
        if (!cb) return
        const layout = editor.getLayoutInfo()
        cb({
          firstVisibleLine: editor.getVisibleRanges()[0]?.startLineNumber ?? 1,
          scrollTop: editor.getScrollTop(),
          scrollHeight: editor.getScrollHeight(),
          viewportHeight: Math.max(1, layout.height - layout.horizontalScrollbarHeight),
        })
      })

      editor.onDidChangeCursorPosition((event) => {
        onCursorPositionChangeRef.current?.({
          lineNumber: event.position.lineNumber,
          column: event.position.column,
        })
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        onSaveRef.current()
      })

      // 显式注册撤销/重做，确保在 setModel、焦点切换等场景下快捷键不丢失。
      // Monaco 内置绑定依赖 keybinding context，editor 实例切换 model 后 context 可能重置。
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ, () => {
        editor.trigger('keyboard', 'undo', null)
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ, () => {
        editor.trigger('keyboard', 'redo', null)
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => {
        onFocusSearchRef.current?.()
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => {
        onFocusSearchRef.current?.()
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyF, () => {
        openSearchPanel('find', { prefillFromSelection: true })
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyH, () => {
        openSearchPanel('replace')
      })

      editor.onKeyDown((event) => {
        const isSearchShortcut = (event.ctrlKey || event.metaKey) && event.shiftKey && event.keyCode === monaco.KeyCode.KeyF
        if (!isSearchShortcut) return
        event.preventDefault()
        event.stopPropagation()
        onFocusSearchRef.current?.()
      })

      editor.onDidChangeCursorSelection(handleEditorCursorSelectionChange)

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, () => {
        editor.trigger('keyboard', 'editor.action.copyLinesDownAction', null)
      })

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, () => {
        // 删行后 Monaco 默认把光标留在原行号（下一行上移到的位置），不符合直觉；
        // 这里删除第 N 行后把光标移到第 N-1 行行尾，删除首行时保持默认位置。
        const positionBeforeDelete = editor.getPosition()
        editor.trigger('keyboard', 'editor.action.deleteLines', null)
        const model = editor.getModel()
        if (!model || !positionBeforeDelete || positionBeforeDelete.lineNumber <= 1) return
        const previousLine = positionBeforeDelete.lineNumber - 1
        editor.setPosition({ lineNumber: previousLine, column: model.getLineMaxColumn(previousLine) })
      })

      const handleEditorContextMenu = (e: MonacoEditor.IEditorMouseEvent) => {
        const targetType = e.target.type
        if (targetType === monaco.editor.MouseTargetType.OVERLAY_WIDGET || targetType === monaco.editor.MouseTargetType.CONTENT_WIDGET || targetType === monaco.editor.MouseTargetType.SCROLLBAR) {
          return
        }
        e.event.preventDefault()
        e.event.stopPropagation()

        // Ctrl + 右键：打开项目级通用右键卡片；普通右键继续使用编辑器封装菜单。
        const browserEvent = e.event.browserEvent
        if (browserEvent.ctrlKey && onRequestProjectContextMenuRef.current) {
          setEditorContextMenu(null)
          onRequestProjectContextMenuRef.current(browserEvent.clientX, browserEvent.clientY)
          return
        }

        const model = editor.getModel()
        if (!model) return

        // 复刻 VS Code 右键行为：点击位置不在当前选区内时移动光标过去。
        const position = e.target.position
        if (position) {
          const selections = editor.getSelections()
          const inSelection = selections ? selections.some((selection) => selection.containsPosition(position)) : false
          if (!inSelection) editor.setPosition(position)
        }
        editor.focus()

        const languageId = model.getLanguageId()
        const languageConfiguration = (monaco.languages as unknown as { getLanguageConfiguration?: (languageId: string) => { comments?: unknown } | undefined }).getLanguageConfiguration?.(languageId)
        setEditorContextMenu({
          x: e.event.browserEvent.clientX,
          y: e.event.browserEvent.clientY,
          selection: editor.getSelection(),
          isReadOnly: editor.getOption(monaco.editor.EditorOption.readOnly),
          canComment: Boolean(languageConfiguration?.comments),
          canFormat: FORMATTABLE_LANGUAGES.has(languageId),
          currentLineNumber: editor.getPosition()?.lineNumber ?? 1,
        })
      }
      const contextMenuDisposable = editor.onContextMenu(handleEditorContextMenu)

      const refreshFontMetrics = () => {
        monaco.editor.remeasureFonts()
        editor.layout()
        editor.render(true)
      }

      void (async () => {
        if (typeof document === 'undefined' || !document.fonts) return
        await document.fonts.ready
        if (disposed) return
        refreshFontMetrics()
      })()

      let removeFontListener: (() => void) | undefined
      if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.addEventListener === 'function') {
        const onFontsLoaded = () => {
          if (disposed) return
          refreshFontMetrics()
        }
        document.fonts.addEventListener('loadingdone', onFontsLoaded)
        removeFontListener = () => {
          document.fonts.removeEventListener('loadingdone', onFontsLoaded)
        }
      }

      const initialCb = onScrollStateChangeRef.current
      if (initialCb) {
        const layout = editor.getLayoutInfo()
        initialCb({
          firstVisibleLine: editor.getVisibleRanges()[0]?.startLineNumber ?? 1,
          scrollTop: editor.getScrollTop(),
          scrollHeight: editor.getScrollHeight(),
          viewportHeight: Math.max(1, layout.height - layout.horizontalScrollbarHeight),
        })
      }

      const initialPosition = editor.getPosition()
      if (initialPosition) {
        onCursorPositionChangeRef.current?.({
          lineNumber: initialPosition.lineNumber,
          column: initialPosition.column,
        })
      }

      return () => {
        container.removeEventListener('keydown', handleCaptureKeyDown, true)
        container.removeEventListener('paste', handleCapturePaste, true)
        container.removeEventListener('mousedown', handleDefinitionMouseDown, true)
        container.removeEventListener('mouseup', handleDefinitionMouseUp, true)
        removeFindWidgetHoverGuard()
        removeFontListener?.()
        contextMenuDisposable.dispose()
      }
    }

    let cleanupMonacoSetup: (() => void) | undefined
    void (async () => {
      cleanupMonacoSetup = await setup()
    })()

    return () => {
      disposed = true
      if (cleanupMonacoSetup) {
        cleanupMonacoSetup()
      }
      const editor = editorRef.current
      if (editor) {
        clearRevealHighlight()
        // dispose 前存档视图状态：dispose 后 editor 实例不可用，saveViewState 无法调用。
        saveMonacoViewState(activeModelKeyRef.current, editor.saveViewState())
        editor.dispose()
        editorRef.current = null
      }
      transcriptGutter.syncEditorInstance(null)
      runCodeLensController.syncEditorInstance(null)
      // 模块缓存中的 Model 保留（撤销栈跨挂载不丢失），只释放本实例的引用计数。
      for (const key of Array.from(acquiredModelKeysRef.current)) {
        releaseModelCacheKey(key)
      }
      for (const localModel of localModelsRef.current) {
        localModel.dispose()
      }
      localModelsRef.current = []
      modelRef.current = null
      monacoRef.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setActiveTheme(theme)
  }, [theme])

  useEffect(() => {
    activeThemeRef.current = activeTheme
    const monaco = monacoRef.current
    if (!monaco) return
    monaco.editor.setTheme(activeTheme)
    syncMonacoOverflowWidgetsTheme(activeTheme)
    void syncTextmateTheme(monaco, activeTheme)
  }, [activeTheme])

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    editor.updateOptions({ readOnly: isReadOnly })
  }, [isReadOnly])

  // 字号变更：立即热更新编辑器并持久化到 localStorage；首次挂载时编辑器尚未
  // 创建完成，初始字号已在 setup 内通过 fontSizeRef 应用。
  useEffect(() => {
    writeMonacoEditorFontSizePreference(fontSize)
    const editor = editorRef.current
    if (!editor) return
    editor.updateOptions({ fontSize, lineHeight: monacoLineHeightForFontSize(fontSize) })
  }, [fontSize])

  // 同窗口其它区域（Ctrl+滚轮 / 右键菜单）改了字号偏好时同步热更新。
  useEffect(() => {
    const handleChange = () => setFontSize(readMonacoEditorFontSizePreference())
    window.addEventListener(MONACO_EDITOR_FONT_SIZE_EVENT, handleChange)
    return () => window.removeEventListener(MONACO_EDITOR_FONT_SIZE_EVENT, handleChange)
  }, [])

  useEffect(() => {
    const monaco = monacoRef.current
    const editor = editorRef.current
    if (!monaco || !editor) return

    // 切换文件/语言/内容同步时关闭可能打开的自定义右键菜单。
    setEditorContextMenu(null)

    const currentModel = modelRef.current
    const nextKey = toMonacoModelCacheKey(projectPath, filePath, modelNamespace)
    const previousKey = activeModelKeyRef.current

    const hasFilePath = Boolean(filePath && filePath.trim())
    const nextModel = hasFilePath ? getOrCreateMonacoModel(monaco, projectPath, filePath, value, language, modelNamespace).model : currentModel
    if (!nextModel) return

    if (previousKey !== nextKey) {
      clearRevealHighlight()
      // 仅在真正切换 Model 时释放旧 key；临时模型复用当前 Model 时旧 key 仍被占用。
      if (currentModel !== nextModel) {
        releaseModelCacheKey(previousKey)
      }
    }
    acquireModelCacheKey(nextKey)

    if (currentModel !== nextModel && previousKey !== nextKey) {
      // 切换前先存档旧 key 的视图状态（此时 editor 仍绑定旧 model）。
      saveMonacoViewState(previousKey, editor.saveViewState())
    }

    // 内容基线对账必须在 setModel 之前完成：
    // 切回一个缓存中仍留着「已确认丢弃的编辑」的 Model 时，先把它对齐到父级下发的权威磁盘内容
    // 再绑定，避免出现「被丢弃的编辑闪现一帧、随即又被覆盖」，也避免绑定后两侧真相不一致。
    const isSameBuffer = currentModel === nextModel
    if (nextModel.getValue() !== value) {
      // 撤销栈保护只适用于「同一个 buffer 的自身往返」：
      // 1) value 是本组件 onChange 上报后父级回传的同一内容（React 批处理延迟的往返）；
      // 2) 差异仅为行尾符（Windows CRLF ↔ Monaco 内部 LF），属无实质变更。
      // 跨 key 切换时父级 value 就是磁盘权威，必须无条件对齐——否则缓存里的陈旧编辑
      // 会被当成当前内容，且与 editorValue / isDirty 口径背离。
      const isSelfEmitted = isSameBuffer && value === lastSelfEmittedValueRef.current
      const modelText = nextModel.getValue()
      const eolEquivalent = isSameBuffer && modelText.replace(/\r\n/g, '\n') === value.replace(/\r\n/g, '\n')
      if (!isSelfEmitted && !eolEquivalent) {
        // 真正的磁盘重载/会话恢复/切回已丢弃编辑的文件：以传入内容为新基线。
        // setValue 走 ModelRawFlush 并清空 model 撤销栈（textModel.js _commandManager.clear()），
        // 基线已换，旧撤销项指向不存在的内容，清零是正确语义。
        const liveViewState = isSameBuffer ? editor.saveViewState() : null
        syncGuardRef.current = true
        nextModel.setValue(value)
        syncGuardRef.current = false
        if (liveViewState) {
          editor.restoreViewState(liveViewState)
        }
      }
    }
    // 绑定前对账完毕：以最终内容作为「自身上报值」基准，供后续同 buffer 往返判定。
    lastSelfEmittedValueRef.current = nextModel.getValue()

    if (!isSameBuffer) {
      modelRef.current = nextModel
      editor.setModel(nextModel)
    }

    if (nextModel.getLanguageId() !== language) {
      void ensureTextmateForLanguage(monaco, language)
      monaco.editor.setModelLanguage(nextModel, language)
    } else if (!isTextmateLanguageInstalled(language)) {
      // 分词器安装曾失败（语法分片 / onig 瞬时故障）：后续内容变更顺便重试；
      // 冷却与并发去重由 ensureTextmateForLanguage 内部兜住。
      void ensureTextmateForLanguage(monaco, language)
    }

    if (currentModel !== nextModel) {
      // 切回已有存档的 key 时恢复视图状态并 focus；无存档（首次打开）不抢焦点。
      const savedViewState = getMonacoViewState(nextKey)
      if (savedViewState) {
        editor.restoreViewState(savedViewState)
        editor.focus()
      }
    }

    activeModelKeyRef.current = nextKey
    activeFilePathRef.current = filePath
    flushPendingReveal()
  }, [filePath, language, value, projectPath, modelNamespace, monacoReady])

  return (
    <div className="relative h-full w-full">
      {transcriptGutter.hover && <TranscriptReferenceHoverCard hover={transcriptGutter.hover} onOpenReference={transcriptGutter.openReference} onDismiss={transcriptGutter.dismissPinned} onHoverHold={transcriptGutter.holdHover} />}
      {searchVisible && (
        <MonacoCodeEditorFindBar
          activeSearchMatchIndex={activeSearchMatchIndex}
          onChangeReplaceQuery={setReplaceQuery}
          onChangeSearchQuery={setSearchQuery}
          onCycleSearchHistory={cycleSearchHistory}
          onClose={closeSearchPanel}
          onGoToNextMatch={goToNextMatch}
          onGoToPreviousMatch={goToPreviousMatch}
          onReplaceAllMatches={replaceAllMatches}
          onReplaceCurrentMatch={replaceCurrentMatch}
          onToggleRegex={() => setSearchRegex((prev) => !prev)}
          onToggleReplaceMode={() => setSearchMode((prev) => (prev === 'replace' ? 'find' : 'replace'))}
          onToggleSearchCaseSensitive={() => setSearchCaseSensitive((prev) => !prev)}
          onToggleSearchWholeWord={() => setSearchWholeWord((prev) => !prev)}
          replaceQuery={replaceQuery}
          searchCaseSensitive={searchCaseSensitive}
          searchInputRef={searchInputRef}
          searchMatchCount={searchMatchCount}
          searchMode={searchMode}
          searchQuery={searchQuery}
          searchRegex={searchRegex}
          searchWholeWord={searchWholeWord}
        />
      )}
      <div ref={containerRef} className="h-full w-full" />
      {editorContextMenu ? (
        <MonacoEditorContextMenu
          x={editorContextMenu.x}
          y={editorContextMenu.y}
          selection={editorContextMenu.selection}
          isReadOnly={editorContextMenu.isReadOnly}
          canComment={editorContextMenu.canComment}
          canFormat={editorContextMenu.canFormat}
          currentLineNumber={editorContextMenu.currentLineNumber}
          currentTheme={activeTheme}
          onThemeChange={handleThemeChange}
          currentFontSize={fontSize}
          onFontSizeChange={handleFontSizeChange}
          onAction={runEditorContextMenuAction}
          onGoToLine={runGoToLine}
          onClose={() => setEditorContextMenu(null)}
        />
      ) : null}
    </div>
  )
})
