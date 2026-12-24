import { useCallback, useEffect, useMemo, useState } from 'react'
import { projectFileSessionId } from '../../../shared/transcript/transcript.projectFiles'
import type { TranscriptSession } from '../../../shared/types'
import { inlineProjectFileLinkTokens, useVerifiedInlineFileLinks } from '../../lib/markdownProjectFileLink'
import { useAppStore } from '../../stores/appStore'
import { normalizeTranscriptDisplayMarkdown } from '../transcript/transcriptPage.utils'
import { parseMarkdownDocument } from './code.frontmatterParser'
import { shouldDisableMarkdownSyntaxHighlight } from './code.markdown'
import { resolveTranscriptProjectLinkTarget, resolveTranscriptReferenceClickTarget, transcriptSlugFromProjectRelativePath } from './code.transcriptProjectFiles'
import type { TranscriptContentDrawerTarget } from './TranscriptContentDrawer'

type UseCodeTranscriptMarkdownOptions = {
  projectId: string
  projectPath: string
  relativePath: string | null
  markdownSource: string
  /** RequirementFilePreview 传入的是带 frontmatter 的原始文件内容；编辑器预览传入的已是正文。 */
  stripFrontmatter?: boolean
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
}

const EMPTY_SUMMARIES: never[] = []
const INLINE_CODE_LINK_OPTIONS = { includeInlineCode: true }

/** transcript：按转录页同源逻辑渲染（引用胶囊/快照点击）；original：原始 Markdown 按普通 code 逻辑渲染。 */
export type CodeTranscriptRenderMode = 'transcript' | 'original'

/**
 * Code 区转录 md 同源预览链路：识别 `.yworkbench/transcripts/<slug>.md` 且存在对应转录会话时，
 * 复用转录页的 normalize / 内联引用 / transcript-ref 点击链路，点击代码引用交给 TranscriptContentDrawer。
 */
export function useCodeTranscriptMarkdown({ projectId, projectPath, relativePath, markdownSource, stripFrontmatter = false, onOpenTranscriptReference }: UseCodeTranscriptMarkdownOptions) {
  const summaries = useAppStore((s) => s.transcriptSummariesByProjectId[projectId] ?? EMPTY_SUMMARIES)
  const sessions = useAppStore((s) => s.transcriptSessions)
  const loadTranscriptSession = useAppStore((s) => s.loadTranscriptSession)

  const slug = relativePath ? transcriptSlugFromProjectRelativePath(relativePath) : null
  const transcriptId = slug ? projectFileSessionId(slug) : null
  const summary = transcriptId ? summaries.find((item) => item.id === transcriptId) : undefined
  const session = transcriptId ? sessions[transcriptId] : undefined
  const active = Boolean(transcriptId && onOpenTranscriptReference && (summary || session))
  const transcriptTitle = summary?.title?.trim() || session?.title?.trim() || slug || ''
  const [renderMode, setRenderMode] = useState<CodeTranscriptRenderMode>('transcript')

  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换文件时回到默认的转录渲染
  useEffect(() => {
    setRenderMode('transcript')
  }, [relativePath])

  const baseMarkdown = useMemo(() => {
    if (!active) return ''
    let source = markdownSource
    if (stripFrontmatter) {
      const parsed = parseMarkdownDocument(source)
      if (parsed.hasFrontmatter) source = parsed.markdownBody
    }
    return source
  }, [active, markdownSource, stripFrontmatter])
  const normalized = useMemo(() => normalizeTranscriptDisplayMarkdown(baseMarkdown), [baseMarkdown])

  const transcriptRendered = active && renderMode === 'transcript'
  const verifiedInlineFileLinks = useVerifiedInlineFileLinks(projectPath, normalized, INLINE_CODE_LINK_OPTIONS)
  const transcriptMarkdown = useMemo(() => (active ? inlineProjectFileLinkTokens(normalized, verifiedInlineFileLinks, INLINE_CODE_LINK_OPTIONS) : ''), [active, normalized, verifiedInlineFileLinks])
  const markdown = transcriptRendered ? transcriptMarkdown : baseMarkdown
  const toggleRenderMode = useCallback(() => {
    setRenderMode((previous) => (previous === 'transcript' ? 'original' : 'transcript'))
  }, [])

  const openHref = useCallback(
    async (href: string) => {
      if (!transcriptId || !onOpenTranscriptReference) return
      let loaded: TranscriptSession | null = session ?? null
      if (!loaded) {
        try {
          loaded = await loadTranscriptSession(projectId, transcriptId)
        } catch {
          loaded = null
        }
      }
      const target = resolveTranscriptReferenceClickTarget({ href, session: loaded, transcriptId, transcriptTitle })
      if (target) onOpenTranscriptReference(target)
    },
    [loadTranscriptSession, onOpenTranscriptReference, projectId, session, transcriptId, transcriptTitle],
  )

  const onInternalLinkClick = useCallback(
    (href: string) => {
      void openHref(href)
    },
    [openHref],
  )

  const onProjectFileLinkClick = useCallback(
    (linkPath: string, _rootRelativeFallback?: string | null, line?: number) => {
      if (!transcriptId || !onOpenTranscriptReference) return
      const open = async () => {
        let loaded: TranscriptSession | null = session ?? null
        if (!loaded) {
          try {
            loaded = await loadTranscriptSession(projectId, transcriptId)
          } catch {
            loaded = null
          }
        }
        const target = resolveTranscriptProjectLinkTarget({
          relativePath: linkPath,
          line: line ?? null,
          session: loaded,
          transcriptId,
          transcriptTitle,
        })
        if (target) onOpenTranscriptReference(target)
      }
      void open()
    },
    [loadTranscriptSession, onOpenTranscriptReference, projectId, session, transcriptId, transcriptTitle],
  )

  return {
    active,
    transcriptRendered,
    renderMode,
    toggleRenderMode,
    markdown,
    enableMarkdownSyntaxHighlight: !shouldDisableMarkdownSyntaxHighlight(markdown),
    onInternalLinkClick,
    onProjectFileLinkClick,
  }
}
