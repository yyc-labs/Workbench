import type { editor as MonacoEditor } from 'monaco-editor'
import { type MutableRefObject, useEffect, useRef } from 'react'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useMonacoEditorFontSize } from '../../hooks/useMonacoEditorFontSize'
import { MONO_FONT_STACK } from '../../lib/fonts'
import { getMonacoOverflowWidgetsContainer, installMonacoFindWidgetHoverGuard, type MonacoThemeName, syncMonacoOverflowWidgetsTheme } from '../../lib/monacoEnvironment'
import { monacoLineHeightForFontSize } from '../../lib/monacoFontPreference'
import { loadMonacoEditorModule } from '../../lib/monacoPreload'
import { ensureTextmateForLanguage, syncTextmateTheme } from '../../lib/textmate/textmate.monaco'
import { inferLanguageFromRelativePath } from '../code/code.helpers'

type DetailGitDiffEditorProps = {
  filePath: string
  original: string
  modified: string
  /** 供外层“结构”卡片跳转到指定行；Monaco 实例就绪后写入。 */
  jumpRef?: MutableRefObject<((lineNumber: number) => void) | null>
  /** Monaco 实例就绪通知，外层据此补做自动跳转。 */
  onReady?: () => void
  /** 视口当前行变化，供结构卡片跟随高亮。 */
  onActiveLineChange?: (lineNumber: number | null) => void
}

type DiffEditorRuntime = {
  monaco: typeof import('monaco-editor') | null
  editor: MonacoEditor.IStandaloneDiffEditor | null
  originalModel: MonacoEditor.ITextModel | null
  modifiedModel: MonacoEditor.ITextModel | null
}

export function DetailGitDiffEditor({ filePath, original, modified, jumpRef, onReady, onActiveLineChange }: DetailGitDiffEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const runtimeRef = useRef<DiffEditorRuntime>({ monaco: null, editor: null, originalModel: null, modifiedModel: null })
  const effectiveTheme = useEffectiveTheme()
  const fontSize = useMonacoEditorFontSize()
  const lineHeight = monacoLineHeightForFontSize(fontSize)
  const language = inferLanguageFromRelativePath(filePath) || 'plaintext'
  const themeRef = useRef<MonacoThemeName>(effectiveTheme === 'dark' ? 'vs-dark' : 'vs')
  const initialContentRef = useRef({ original, modified, language })
  initialContentRef.current = { original, modified, language }
  const typographyRef = useRef({ fontSize, lineHeight })
  typographyRef.current = { fontSize, lineHeight }
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const onActiveLineChangeRef = useRef(onActiveLineChange)
  onActiveLineChangeRef.current = onActiveLineChange
  const scrollSubscriptionRef = useRef<{ dispose: () => void } | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let disposed = false
    const removeHoverGuard = installMonacoFindWidgetHoverGuard(container)

    const setup = async () => {
      const monaco = await loadMonacoEditorModule()
      if (disposed) return

      const initial = initialContentRef.current
      const initialTypography = typographyRef.current
      // 与代码页编辑器同源：差异视图也要走 TextMate，否则同一文件在两处高亮不一致。
      await syncTextmateTheme(monaco, themeRef.current)
      await ensureTextmateForLanguage(monaco, initial.language)
      if (disposed) return

      const modelId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const originalModel = monaco.editor.createModel(initial.original, initial.language, monaco.Uri.parse(`inmemory://git-diff-sides/original/${modelId}`))
      const modifiedModel = monaco.editor.createModel(initial.modified, initial.language, monaco.Uri.parse(`inmemory://git-diff-sides/modified/${modelId}`))

      const editor = monaco.editor.createDiffEditor(container, {
        automaticLayout: true,
        fixedOverflowWidgets: true,
        overflowWidgetsDomNode: getMonacoOverflowWidgetsContainer(),
        theme: themeRef.current,
        readOnly: true,
        originalEditable: false,
        renderSideBySide: false,
        // 内联视图里原始侧行号列与当前侧完全相同，compactMode 会隐藏它，只保留一列行号。
        compactMode: true,
        enableSplitViewResizing: false,
        renderOverviewRuler: false,
        minimap: { enabled: false },
        fontFamily: MONO_FONT_STACK,
        fontSize: initialTypography.fontSize,
        lineHeight: initialTypography.lineHeight,
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        renderWhitespace: 'selection',
        hideUnchangedRegions: { enabled: false },
        diffWordWrap: 'off',
        renderMarginRevertIcon: false,
        padding: { top: 8, bottom: 8 },
      })
      editor.setModel({ original: originalModel, modified: modifiedModel })
      syncMonacoOverflowWidgetsTheme(themeRef.current)

      if (disposed) {
        editor.dispose()
        originalModel.dispose()
        modifiedModel.dispose()
        return
      }
      runtimeRef.current = { monaco, editor, originalModel, modifiedModel }
      const modifiedEditor = editor.getModifiedEditor()
      if (jumpRef) {
        jumpRef.current = (lineNumber) => {
          modifiedEditor.revealLineInCenterIfOutsideViewport(lineNumber)
          modifiedEditor.setPosition({ lineNumber, column: 1 })
        }
      }
      const reportVisibleLine = () => {
        onActiveLineChangeRef.current?.(modifiedEditor.getVisibleRanges()[0]?.startLineNumber ?? null)
      }
      scrollSubscriptionRef.current = modifiedEditor.onDidScrollChange(reportVisibleLine)
      reportVisibleLine()
      onReadyRef.current?.()
    }

    void setup()

    return () => {
      disposed = true
      removeHoverGuard()
      scrollSubscriptionRef.current?.dispose()
      scrollSubscriptionRef.current = null
      const runtime = runtimeRef.current
      runtime.editor?.dispose()
      runtime.originalModel?.dispose()
      runtime.modifiedModel?.dispose()
      runtimeRef.current = { monaco: null, editor: null, originalModel: null, modifiedModel: null }
      if (jumpRef) jumpRef.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    themeRef.current = effectiveTheme === 'dark' ? 'vs-dark' : 'vs'
    const runtime = runtimeRef.current
    if (!runtime.monaco) return
    runtime.monaco.editor.setTheme(themeRef.current)
    syncMonacoOverflowWidgetsTheme(themeRef.current)
    void syncTextmateTheme(runtime.monaco, themeRef.current)
  }, [effectiveTheme])

  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime.editor) return
    runtime.editor.updateOptions({ fontFamily: MONO_FONT_STACK, fontSize, lineHeight })
    runtime.editor.layout()
  }, [fontSize, lineHeight])

  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime.monaco || !runtime.originalModel || !runtime.modifiedModel) return
    if (runtime.originalModel.getLanguageId() !== language) {
      void ensureTextmateForLanguage(runtime.monaco, language)
      runtime.monaco.editor.setModelLanguage(runtime.originalModel, language)
    }
    if (runtime.modifiedModel.getLanguageId() !== language) {
      void ensureTextmateForLanguage(runtime.monaco, language)
      runtime.monaco.editor.setModelLanguage(runtime.modifiedModel, language)
    }
  }, [language])

  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime.editor || !runtime.originalModel || !runtime.modifiedModel) return
    if (runtime.originalModel.getValue() !== original) runtime.originalModel.setValue(original)
    if (runtime.modifiedModel.getValue() !== modified) runtime.modifiedModel.setValue(modified)
  }, [original, modified])

  return (
    <div className="h-full min-h-0 w-full">
      <div ref={containerRef} className="h-full min-h-0 w-full" />
    </div>
  )
}
