import type { editor as MonacoEditor } from 'monaco-editor'
import { useEffect, useRef } from 'react'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useMonacoEditorFontSize } from '../../hooks/useMonacoEditorFontSize'
import { MONO_FONT_STACK } from '../../lib/fonts'
import { getMonacoOverflowWidgetsContainer, installMonacoFindWidgetHoverGuard, type MonacoThemeName, syncMonacoOverflowWidgetsTheme } from '../../lib/monacoEnvironment'
import { monacoLineHeightForFontSize } from '../../lib/monacoFontPreference'
import { loadMonacoEditorModule } from '../../lib/monacoPreload'
import { inferLanguageFromRelativePath } from '../code/code.helpers'

type DetailGitDiffEditorProps = {
  filePath: string
  original: string
  modified: string
}

type DiffEditorRuntime = {
  monaco: typeof import('monaco-editor') | null
  editor: MonacoEditor.IStandaloneDiffEditor | null
  originalModel: MonacoEditor.ITextModel | null
  modifiedModel: MonacoEditor.ITextModel | null
}

export function DetailGitDiffEditor({ filePath, original, modified }: DetailGitDiffEditorProps) {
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
    }

    void setup()

    return () => {
      disposed = true
      removeHoverGuard()
      const runtime = runtimeRef.current
      runtime.editor?.dispose()
      runtime.originalModel?.dispose()
      runtime.modifiedModel?.dispose()
      runtimeRef.current = { monaco: null, editor: null, originalModel: null, modifiedModel: null }
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    themeRef.current = effectiveTheme === 'dark' ? 'vs-dark' : 'vs'
    const runtime = runtimeRef.current
    if (!runtime.monaco) return
    runtime.monaco.editor.setTheme(themeRef.current)
    syncMonacoOverflowWidgetsTheme(themeRef.current)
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
    if (runtime.originalModel.getLanguageId() !== language) runtime.monaco.editor.setModelLanguage(runtime.originalModel, language)
    if (runtime.modifiedModel.getLanguageId() !== language) runtime.monaco.editor.setModelLanguage(runtime.modifiedModel, language)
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
