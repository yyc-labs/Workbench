import { type CSSProperties, useMemo, type RefObject } from 'react'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { createMarkdownComponents } from '../code/code.markdown'
import { parseMarkdownDocument } from '../code/code.frontmatterParser'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT, markdownPreviewZoom } from '../../lib/markdownPreviewFontSize'
import { MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT } from '../../lib/markdownPreviewSideGap'
import { useAppStore } from '../../stores/appStore'
import { MarkdownFrontmatterMetaCard } from './MarkdownFrontmatterMetaCard'
import { resolveMarkdownDocumentBase } from './markdownDocumentLinks'
import { resolveMarkdownLinkTargetWithRootFallback } from '../code/code.markdownLinkTarget'

type MarkdownDocumentReadOnlyPreviewProps = {
  content: string
  activePath: string | null
  previewRootRef: RefObject<HTMLDivElement>
  onOpenPath: (path: string) => void
  className?: string
  /** 预览字号（px）；按比例整体缩放内容，与 Code 页 md 预览共用同一偏好。 */
  fontSize?: number
  /** 正文左右留白（px）；与转录页、Code 页 md 预览共用同一偏好。 */
  sideGap?: number
}

function toPosixAbsolutePath(value: string, relativePath: string): string {
  const rootSegments = value.trim().replace(/\\/g, '/').split('/').filter(Boolean)
  const relativeSegments = relativePath.trim().replace(/\\/g, '/').split('/').filter(Boolean)
  return [...rootSegments, ...relativeSegments].join('/')
}

export function MarkdownDocumentReadOnlyPreview({ content, activePath, previewRootRef, onOpenPath, className, fontSize = MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT, sideGap = MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT }: MarkdownDocumentReadOnlyPreviewProps) {
  const effectiveTheme = useEffectiveTheme()
  const projects = useAppStore((state) => state.projects)

  const base = useMemo(() => (activePath ? resolveMarkdownDocumentBase(activePath, projects) : { projectPath: '', activeRelativePath: '' }), [activePath, projects])

  const parsedDoc = useMemo(() => parseMarkdownDocument(content), [content])
  const previewContent = parsedDoc.hasFrontmatter ? parsedDoc.markdownBody : content

  const components = useMemo(
    () =>
      createMarkdownComponents({
        projectPath: base.projectPath,
        activeRelativePath: base.activeRelativePath,
        themeMode: effectiveTheme,
        enableMarkdownSyntaxHighlight: true,
        onProjectFileLinkClick: (relativePath, rootRelativeFallback) => {
          if (!base.projectPath || !relativePath) return
          void resolveMarkdownLinkTargetWithRootFallback(base.projectPath, relativePath, rootRelativeFallback).then((target) => {
            // 该页面没有文件树，目录/缺失目标不处理（目录入口文件已在 resolve 内尝试命中）
            if (target.kind !== 'file') return
            onOpenPath(toPosixAbsolutePath(base.projectPath, target.relativePath))
          })
        },
      }),
    [base, effectiveTheme, onOpenPath],
  )

  return (
    <div ref={previewRootRef} className={['markdown-document-preview', 'code-markdown-preview-scroll-root', className].filter(Boolean).join(' ')} style={{ '--markdown-preview-side-gap': `${sideGap}px` } as CSSProperties}>
      <article className="code-markdown-content code-markdown-content--viewport-scroll markdown-document-preview-content" style={{ zoom: markdownPreviewZoom(fontSize) }}>
        <MarkdownFrontmatterMetaCard entries={parsedDoc.frontmatterEntries} />
        <MarkdownPreviewSurface content={previewContent} components={components} forceRenderAllBlocks previewRootRef={previewRootRef} />
      </article>
    </div>
  )
}
