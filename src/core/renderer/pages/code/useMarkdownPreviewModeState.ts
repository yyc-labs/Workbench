import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Components } from 'react-markdown'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { parseMarkdownDocument } from './code.frontmatterParser'
import {
  createMarkdownComponents,
  dirnameFromRelativePath,
  joinPosixPaths,
  MARKDOWN_PASTE_IMAGE_DIRECTORY,
  type MarkdownStructuredBlockClickPayload,
  normalizeMarkdownImageExtensionFromMime,
  parseImageFileFromClipboardEvent,
  relativePosixPath,
  resolveMonacoTheme,
  sanitizeMarkdownImageAlt,
  shouldDisableMarkdownSyntaxHighlight,
} from './code.markdown'
import { useMarkdownLinkOpenMode } from './code.markdownLinkOpenMode'
import type { MarkdownPreviewMode } from './code.workspace.types'
import { markMarkdownPreviewPerformance, measureMarkdownPreviewSync } from './markdownPreviewPerformance'
import type { TranscriptContentDrawerTarget } from './TranscriptContentDrawer'
import { useCodeTranscriptMarkdown } from './useCodeTranscriptMarkdown'

const MARKDOWN_PREVIEW_DEBOUNCE_MS = 220

type UseMarkdownPreviewModeStateOptions = {
  activeRelativePath: string | null
  editorValue: string
  isNarrowViewport: boolean
  projectId: string
  projectPath: string
  onProjectFileLinkClick: (relativePath: string, rootRelativeFallback?: string | null, line?: number) => void
  /** 全局打开方式为「在工作区打开」时的目标（非转录渲染）；省略时回退到 onProjectFileLinkClick。 */
  onProjectFileLinkInWorkspace?: (relativePath: string, rootRelativeFallback?: string | null, line?: number) => void
  /** 全局打开方式为「替换工作区最后一个面板」时的目标；省略时回退到 onProjectFileLinkInWorkspace。 */
  onProjectFileLinkInWorkspaceReplaceLast?: (relativePath: string, rootRelativeFallback?: string | null, line?: number) => void
  /** 转录 md 代码引用点击：打开引用抽屉；省略时不走转录同源链路。 */
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
  themeMode: 'system' | 'light' | 'dark'
}

type MarkdownStructuredPreviewState = {
  kind: MarkdownStructuredBlockClickPayload['kind']
  startLine: number
  endLine: number
  markdown: string
}

type MarkdownCodePreviewState = {
  codeText: string
  language: string
}

function sliceMarkdownLines(markdown: string, startLine: number, endLine: number): string {
  if (!markdown) return ''
  const lines = markdown.split('\n')
  const safeStartLine = Math.max(1, Math.floor(startLine))
  const safeEndLine = Math.max(safeStartLine, Math.floor(endLine))
  return lines
    .slice(safeStartLine - 1, safeEndLine)
    .join('\n')
    .trim()
}

export function useMarkdownPreviewModeState({ activeRelativePath, editorValue, isNarrowViewport, projectId, projectPath, onProjectFileLinkClick, onProjectFileLinkInWorkspace, onProjectFileLinkInWorkspaceReplaceLast, onOpenTranscriptReference, themeMode }: UseMarkdownPreviewModeStateOptions) {
  const [markdownPreviewMode, setMarkdownPreviewMode] = useState<MarkdownPreviewMode>('preview')
  const [linkOpenMode] = useMarkdownLinkOpenMode()
  const effectiveTheme = useEffectiveTheme()
  const [structuredPreview, setStructuredPreview] = useState<MarkdownStructuredPreviewState | null>(null)
  const [codePreview, setCodePreview] = useState<MarkdownCodePreviewState | null>(null)
  const [previewEditorValue, setPreviewEditorValue] = useState(editorValue)
  const previousPreviewPathRef = useRef(activeRelativePath)
  const previousPreviewModeRef = useRef<MarkdownPreviewMode>('edit')

  const isMarkdownFile = useMemo(() => {
    const normalized = (activeRelativePath ?? '').toLowerCase()
    return normalized.endsWith('.md') || normalized.endsWith('.markdown') || normalized.endsWith('.mdx') || normalized.endsWith('.mdc')
  }, [activeRelativePath])

  const isMdcFile = useMemo(() => {
    const normalized = (activeRelativePath ?? '').toLowerCase()
    return normalized.endsWith('.mdc')
  }, [activeRelativePath])

  const shouldParseFrontmatter = useMemo(() => {
    const normalized = (activeRelativePath ?? '').toLowerCase()
    return normalized.endsWith('.md') || normalized.endsWith('.markdown') || normalized.endsWith('.mdx') || normalized.endsWith('.mdc')
  }, [activeRelativePath])

  const parsedMarkdownDoc = useMemo(() => (shouldParseFrontmatter ? measureMarkdownPreviewSync('frontmatter.parse', () => parseMarkdownDocument(editorValue)) : null), [editorValue, shouldParseFrontmatter])

  useEffect(() => {
    markMarkdownPreviewPerformance('markdown.input-received')

    const pathChanged = previousPreviewPathRef.current !== activeRelativePath
    previousPreviewPathRef.current = activeRelativePath
    if (!isMarkdownFile || pathChanged) {
      setPreviewEditorValue(editorValue)
      return
    }

    const timer = window.setTimeout(() => {
      setPreviewEditorValue(editorValue)
    }, MARKDOWN_PREVIEW_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [activeRelativePath, editorValue, isMarkdownFile])

  // The file path and editor value switch together, but the debounced preview
  // state is updated after paint. Use the current editor value for that first
  // render so the previous file cannot flash as the new file's preview.
  const previewEditorValueForActivePath = previousPreviewPathRef.current === activeRelativePath ? previewEditorValue : editorValue

  const effectiveMarkdownPreviewMode = isMarkdownFile ? (markdownPreviewMode === 'split' && isNarrowViewport ? 'preview' : markdownPreviewMode) : 'edit'

  useEffect(() => {
    const modeChanged = previousPreviewModeRef.current !== effectiveMarkdownPreviewMode
    previousPreviewModeRef.current = effectiveMarkdownPreviewMode
    if (modeChanged && effectiveMarkdownPreviewMode !== 'edit') {
      setPreviewEditorValue(editorValue)
    }
  }, [editorValue, effectiveMarkdownPreviewMode])

  const parsedMarkdownPreviewDoc = useMemo(() => (shouldParseFrontmatter ? measureMarkdownPreviewSync('preview.frontmatter.parse', () => parseMarkdownDocument(previewEditorValueForActivePath)) : null), [previewEditorValueForActivePath, shouldParseFrontmatter])

  const markdownPreviewContent = useMemo(() => {
    if (parsedMarkdownPreviewDoc?.hasFrontmatter) {
      return parsedMarkdownPreviewDoc.markdownBody
    }
    return previewEditorValueForActivePath
  }, [parsedMarkdownPreviewDoc, previewEditorValueForActivePath])

  const enableMarkdownSyntaxHighlight = useMemo(() => !shouldDisableMarkdownSyntaxHighlight(markdownPreviewContent), [markdownPreviewContent])

  const transcriptMarkdown = useCodeTranscriptMarkdown({
    projectId,
    projectPath,
    relativePath: activeRelativePath,
    markdownSource: markdownPreviewContent,
    stripFrontmatter: false,
    onOpenTranscriptReference,
  })
  const transcriptActive = transcriptMarkdown.active
  const transcriptRendered = transcriptMarkdown.transcriptRendered
  const transcriptMarkdownContent = transcriptMarkdown.markdown
  const transcriptInternalLinkClick = transcriptMarkdown.onInternalLinkClick
  const transcriptProjectLinkClick = transcriptMarkdown.onProjectFileLinkClick
  const renderedMarkdownPreviewContent = transcriptActive ? transcriptMarkdownContent : markdownPreviewContent
  const effectiveMarkdownSyntaxHighlight = transcriptActive ? transcriptMarkdown.enableMarkdownSyntaxHighlight : enableMarkdownSyntaxHighlight

  const isShowingEditor = effectiveMarkdownPreviewMode !== 'preview'
  const isShowingPreview = effectiveMarkdownPreviewMode === 'preview' || effectiveMarkdownPreviewMode === 'split'
  const shouldHandleFindInPreview = isMarkdownFile && isShowingPreview && !isShowingEditor

  const monacoTheme = useMemo(() => (effectiveTheme === 'dark' ? 'vs-dark' : resolveMonacoTheme(themeMode)), [effectiveTheme, themeMode])

  // 树刷新/展开集合/转录 session 加载会让点击回调换身份，进而重建整份 components：
  // createMarkdownComponents 每次都返回新的标签组件，React 视为类型变更 → 整棵子树卸载重挂，
  // 懒渲染块状态归零、预览滚动位置重置到顶部。所有点击回调经 ref 间接调用，
  // components 身份只跟随真正影响渲染的值；左键点击同时按全局记忆的打开方式分派。
  const transcriptInternalLinkClickRef = useRef(transcriptInternalLinkClick)
  transcriptInternalLinkClickRef.current = transcriptInternalLinkClick
  const dispatchProjectLinkClickRef = useRef(onProjectFileLinkClick)
  dispatchProjectLinkClickRef.current = (relativePath, rootRelativeFallback, line) => {
    if (linkOpenMode === 'workspace' || linkOpenMode === 'workspace-replace-last') {
      if (transcriptRendered) {
        transcriptProjectLinkClick(relativePath, rootRelativeFallback, line)
        return
      }
      if (linkOpenMode === 'workspace-replace-last' && onProjectFileLinkInWorkspaceReplaceLast) {
        onProjectFileLinkInWorkspaceReplaceLast(relativePath, rootRelativeFallback, line)
        return
      }
      if (onProjectFileLinkInWorkspace) {
        onProjectFileLinkInWorkspace(relativePath, rootRelativeFallback, line)
        return
      }
    }
    onProjectFileLinkClick(relativePath, rootRelativeFallback, line)
  }

  const markdownComponents = useMemo<Components>(
    () =>
      createMarkdownComponents({
        activeRelativePath: transcriptRendered ? null : activeRelativePath,
        enableMarkdownSyntaxHighlight: effectiveMarkdownSyntaxHighlight,
        lineOffset: parsedMarkdownPreviewDoc?.markdownBodyLineOffset ?? 0,
        onCodeBlockExpand: (payload) => {
          setCodePreview(payload)
        },
        onInternalLinkClick: transcriptRendered ? (href) => transcriptInternalLinkClickRef.current(href) : undefined,
        onProjectFileLinkClick: (relativePath, rootRelativeFallback, line) => {
          dispatchProjectLinkClickRef.current(relativePath, rootRelativeFallback, line)
        },
        onStructuredBlockClick: (payload) => {
          const markdownBodyLineOffset = parsedMarkdownPreviewDoc?.markdownBodyLineOffset ?? 0
          const bodyStartLine = Math.max(1, payload.startLine - markdownBodyLineOffset)
          const bodyEndLine = Math.max(bodyStartLine, payload.endLine - markdownBodyLineOffset)
          const markdown = sliceMarkdownLines(renderedMarkdownPreviewContent, bodyStartLine, bodyEndLine)
          if (!markdown) return
          setStructuredPreview({
            ...payload,
            markdown,
          })
        },
        projectPath,
        themeMode: effectiveTheme,
      }),
    [activeRelativePath, effectiveMarkdownSyntaxHighlight, effectiveTheme, parsedMarkdownPreviewDoc?.markdownBodyLineOffset, projectPath, renderedMarkdownPreviewContent, transcriptRendered],
  )

  const structuredPreviewComponents = useMemo<Components>(
    () =>
      createMarkdownComponents({
        activeRelativePath: transcriptRendered ? null : activeRelativePath,
        enableMermaidInlineZoom: false,
        enableMarkdownSyntaxHighlight: effectiveMarkdownSyntaxHighlight,
        onInternalLinkClick: transcriptRendered
          ? (href) => {
              setStructuredPreview(null)
              transcriptInternalLinkClickRef.current(href)
            }
          : undefined,
        onProjectFileLinkClick: (relativePath, rootRelativeFallback, line) => {
          setStructuredPreview(null)
          dispatchProjectLinkClickRef.current(relativePath, rootRelativeFallback, line)
        },
        projectPath,
        themeMode: effectiveTheme,
      }),
    [activeRelativePath, effectiveMarkdownSyntaxHighlight, effectiveTheme, projectPath, transcriptRendered],
  )

  const handlePasteImage = useCallback(
    async (file: File | null, clipboardEvent?: ClipboardEvent): Promise<string | null> => {
      if (!isMarkdownFile || !activeRelativePath) return null
      const fromClipboardEvent = clipboardEvent ? parseImageFileFromClipboardEvent(clipboardEvent) : null
      const candidateFile = fromClipboardEvent ?? file

      if (!candidateFile || !candidateFile.type || !candidateFile.type.startsWith('image/')) {
        const pngBase64 = window.electronAPI.readClipboardImagePngBase64()
        if (!pngBase64) return null

        const fileDirectory = dirnameFromRelativePath(activeRelativePath)
        const imageDirectory = fileDirectory ? joinPosixPaths(fileDirectory, MARKDOWN_PASTE_IMAGE_DIRECTORY) : MARKDOWN_PASTE_IMAGE_DIRECTORY
        const savedImage = await window.electronAPI.writeProjectImageFile(projectPath, imageDirectory, 'png', pngBase64)
        const relativeImagePath = relativePosixPath(fileDirectory, savedImage.relativePath)
        const normalizedRelativeImagePath = relativeImagePath.startsWith('./') || relativeImagePath.startsWith('../') ? relativeImagePath : `./${relativeImagePath}`
        const alt = sanitizeMarkdownImageAlt(savedImage.relativePath)
        return `![${alt}](${normalizedRelativeImagePath})`
      }

      const fileDirectory = dirnameFromRelativePath(activeRelativePath)
      const imageDirectory = fileDirectory ? joinPosixPaths(fileDirectory, MARKDOWN_PASTE_IMAGE_DIRECTORY) : MARKDOWN_PASTE_IMAGE_DIRECTORY
      const extension = normalizeMarkdownImageExtensionFromMime(candidateFile.type)
      const arrayBuffer = await candidateFile.arrayBuffer()
      const bytes = new Uint8Array(arrayBuffer)

      let binary = ''
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i])
      }
      const dataBase64 = btoa(binary)

      const savedImage = await window.electronAPI.writeProjectImageFile(projectPath, imageDirectory, extension, dataBase64)
      const relativeImagePath = relativePosixPath(fileDirectory, savedImage.relativePath)
      const normalizedRelativeImagePath = relativeImagePath.startsWith('./') || relativeImagePath.startsWith('../') ? relativeImagePath : `./${relativeImagePath}`
      const alt = sanitizeMarkdownImageAlt(savedImage.relativePath)
      return `![${alt}](${normalizedRelativeImagePath})`
    },
    [activeRelativePath, isMarkdownFile, projectPath],
  )

  return {
    closeStructuredPreview: useCallback(() => {
      setStructuredPreview(null)
    }, []),
    closeCodePreview: useCallback(() => {
      setCodePreview(null)
    }, []),
    codePreview,
    effectiveMarkdownPreviewMode,
    effectiveTheme,
    handlePasteImage,
    isMarkdownFile,
    isMdcFile,
    isMarkdownPreviewStale: isShowingPreview && previewEditorValueForActivePath !== editorValue,
    isShowingEditor,
    isShowingPreview,
    markdownComponents,
    markdownPreviewContent: renderedMarkdownPreviewContent,
    markdownPreviewMode,
    monacoTheme,
    parsedMarkdownDoc,
    setMarkdownPreviewMode,
    structuredPreview,
    structuredPreviewComponents,
    shouldHandleFindInPreview,
    transcriptRenderMode: transcriptActive ? transcriptMarkdown.renderMode : null,
    toggleTranscriptRenderMode: transcriptMarkdown.toggleRenderMode,
    transcriptRendered,
    transcriptProjectLinkClick,
  }
}
