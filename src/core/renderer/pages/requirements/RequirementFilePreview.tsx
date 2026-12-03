import { FileCode2, FolderOpen } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileReadResult } from '../../../shared/types'
import { MonacoTextViewer } from '../../components/MonacoTextViewer'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import type { InterpolationValues } from '../../i18n/messages'
import { createMarkdownComponents } from '../code/code.markdown'
import { resolveMarkdownLinkTargetWithRootFallback } from '../code/code.markdownLinkTarget'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { FileImageViewer } from '../code/viewers/FileImageViewer'

type PreviewState = 'loading' | 'ready' | 'error'

type RequirementFilePreviewProps = {
  projectPath: string
  relativePath: string
  /** 树里点开目录/无预览能力的文件时给出的兜底动作。 */
  onRevealFolder: (relativePath: string) => void
  onOpenInCodePage: (relativePath: string) => void
  t: (key: string, values?: InterpolationValues) => string
}

/** 只读预览：文本走 Monaco、Markdown 走渲染、图片走查看器，其余类型给「去代码页」入口。 */
export function RequirementFilePreview({ projectPath, relativePath, onRevealFolder, onOpenInCodePage, t }: RequirementFilePreviewProps) {
  const effectiveTheme = useEffectiveTheme()
  const monacoTheme = effectiveTheme === 'dark' ? 'vs-dark' : 'vs'
  const [state, setState] = useState<PreviewState>('loading')
  const [result, setResult] = useState<ProjectFileReadResult | null>(null)
  const [errorMessage, setErrorMessage] = useState('')

  useEffect(() => {
    if (!projectPath || !relativePath) return
    let cancelled = false
    setState('loading')
    setErrorMessage('')
    const startedAt = Date.now()
    console.log(`[file-preview:diag] read start ${relativePath}`)
    void window.electronAPI
      .readProjectFile(projectPath, relativePath)
      .then((read) => {
        if (cancelled) return
        console.log(`[file-preview:diag] read end ${relativePath} +${Date.now() - startedAt}ms kind=${read.kind}`)
        setResult(read)
        setState('ready')
      })
      .catch((error) => {
        if (cancelled) return
        console.warn(`[file-preview:diag] read failed ${relativePath} +${Date.now() - startedAt}ms`, error)
        setErrorMessage(error instanceof Error ? error.message : String(error))
        setState('error')
      })
    return () => {
      cancelled = true
    }
  }, [projectPath, relativePath])

  const previewRootRef = useRef<HTMLDivElement | null>(null)

  const markdownComponents = useMemo(
    () =>
      createMarkdownComponents({
        projectPath,
        activeRelativePath: relativePath,
        themeMode: effectiveTheme,
        enableMarkdownSyntaxHighlight: true,
        onProjectFileLinkClick: (linkPath, rootRelativeFallback) => {
          void resolveMarkdownLinkTargetWithRootFallback(projectPath, linkPath, rootRelativeFallback).then((target) => {
            if (target.kind !== 'file') return
            onOpenInCodePage(target.relativePath)
          })
        },
      }),
    [onOpenInCodePage, projectPath, relativePath, effectiveTheme],
  )

  if (state === 'loading') {
    return <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
  }

  if (state === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <FileCode2 className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
        <p className="text-xs text-[color:var(--color-foreground)]">{t('requirement.viewer.readFailed')}</p>
        <p className="max-w-[420px] break-all text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{errorMessage}</p>
      </div>
    )
  }

  const file = result
  if (!file) return null

  if (file.kind === 'image') {
    const dataUrl = file.encoding === 'base64' ? `data:${file.mimeType ?? 'image/png'};base64,${file.content}` : ''
    if (!dataUrl) return null
    return <FileImageViewer src={dataUrl} projectPath={projectPath} relativePath={relativePath} monacoTheme={monacoTheme} />
  }

  if (file.kind === 'markdown') {
    return (
      <div ref={previewRootRef} className="requirements-markdown-body requirements-markdown-body--roomy h-full min-h-0 overflow-y-auto">
        <article className="code-markdown-content">
          <MarkdownPreviewSurface content={file.content} components={markdownComponents} forceRenderAllBlocks previewRootRef={previewRootRef} />
        </article>
      </div>
    )
  }

  const previewable = file.kind === 'text' || file.encoding === 'utf-8'
  if (!previewable) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <FileCode2 className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
        <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.viewer.unsupported')}</p>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => onOpenInCodePage(relativePath)} className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)]">
            <FileCode2 className="h-3.5 w-3.5" />
            {t('requirement.viewer.openInCode')}
          </button>
          <button type="button" onClick={() => onRevealFolder(relativePath)} className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
            <FolderOpen className="h-3.5 w-3.5" />
            {t('requirement.viewer.reveal')}
          </button>
        </div>
      </div>
    )
  }

  return <MonacoTextViewer value={file.content} filePath={relativePath} language={file.language || 'plaintext'} readOnly focusOnReveal={false} modelNamespace="requirements-file-preview" stickyScroll />
}
