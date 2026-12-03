import { X } from 'lucide-react'
import { type CSSProperties, memo, type Ref, type RefObject, useRef } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { ContentCaptureButton } from '../../components/ContentCaptureButton'
import { ModalShell } from '../../components/ModalShell'
import { StructuredPreviewTableWidthControl, useStructuredPreviewTableWidth } from '../../components/StructuredPreviewTableWidth'
import { ZoomPanViewport } from '../../components/ZoomPanViewport'
import type { InterpolationValues, MessageKey, ResolvedLocale, SettingsSectionMessageKey } from '../../i18n/messages'
import type { MarkdownCodeBlockExpandPayload, MarkdownStructuredBlockClickPayload } from '../code/code.markdown'
import { MARKDOWN_BASE_REMARK_PLUGINS } from '../code/code.markdownInlineSvg'
import { transformMarkdownUrl } from '../code/code.markdownUrls'
import { MarkdownPreviewVisibilityProvider } from '../code/code.markdownVisibility'

export type TranscriptStructuredPreviewState = {
  kind: MarkdownStructuredBlockClickPayload['kind']
  startLine: number
  endLine: number
  markdown: string
}

export type TranscriptCodePreviewState = MarkdownCodeBlockExpandPayload

type CaptureState = {
  status: 'idle' | 'running' | 'success' | 'error'
  targetRef: Ref<HTMLDivElement>
  contentRef: Ref<HTMLElement>
  capture: () => Promise<boolean>
}

type TranscriptPreviewModalsProps = {
  structuredPreview: TranscriptStructuredPreviewState | null
  codePreview: TranscriptCodePreviewState | null
  structuredPreviewMarkdown: string
  structuredPreviewComponents: Components
  structuredPreviewCapture: CaptureState
  structuredPreviewCaptureLabel: string
  codePreviewCapture: CaptureState
  codePreviewCaptureLabel: string
  codePreviewLanguageLabel: string
  effectiveTheme: 'light' | 'dark'
  locale: ResolvedLocale
  t: (key: MessageKey | SettingsSectionMessageKey, values?: InterpolationValues) => string
  formatStructuredBlockKindLabel: (locale: ResolvedLocale, value: string) => string
  onCloseStructuredPreview: () => void
  onCloseCodePreview: () => void
}

// Blocks render lazily against the zoom viewport (root=viewport): content far
// outside the visible region stays a placeholder until panning/zooming brings
// it near, and 「复制为图片」 force-materializes everything before capturing
// (see useScrollableContentCapture + capture body-class gate in
// code.markdownVisibility).
const StructuredPreviewMarkdown = memo(function StructuredPreviewMarkdown({ contentRef, markdown, components, viewportRootRef }: { contentRef?: Ref<HTMLElement>; markdown: string; components: Components; viewportRootRef: RefObject<HTMLDivElement | null> }) {
  return (
    <article ref={contentRef} className="code-markdown-content code-markdown-content--modal transcript-markdown-content px-5 py-8">
      <MarkdownPreviewVisibilityProvider rootRef={viewportRootRef}>
        <ReactMarkdown remarkPlugins={MARKDOWN_BASE_REMARK_PLUGINS} components={components} urlTransform={transformMarkdownUrl}>
          {markdown}
        </ReactMarkdown>
      </MarkdownPreviewVisibilityProvider>
    </article>
  )
})

export function TranscriptPreviewModals({
  structuredPreview,
  codePreview,
  structuredPreviewMarkdown,
  structuredPreviewComponents,
  structuredPreviewCapture,
  structuredPreviewCaptureLabel,
  codePreviewCapture,
  codePreviewCaptureLabel,
  codePreviewLanguageLabel,
  effectiveTheme,
  locale,
  t,
  formatStructuredBlockKindLabel,
  onCloseStructuredPreview,
  onCloseCodePreview,
}: TranscriptPreviewModalsProps) {
  const [structuredPreviewTableWidth, setStructuredPreviewTableWidth] = useStructuredPreviewTableWidth()
  const structuredPreviewViewportRef = useRef<HTMLDivElement | null>(null)
  return (
    <>
      <ModalShell open={Boolean(structuredPreview)} onClose={onCloseStructuredPreview} widthClassName="max-w-[min(1280px,calc(100vw-40px))]" baseZIndex={1180} ariaLabel={t('transcript.structuredPreview')} overlayClassName="backdrop-blur-0 bg-black/18" panelClassName="transcript-structured-preview-modal p-4 sm:p-5">
        <div className={`relative flex h-full min-h-0 flex-col${structuredPreviewTableWidth > 0 ? ' has-structured-preview-table-limit' : ''}`} style={{ '--structured-preview-table-max-width': structuredPreviewTableWidth > 0 ? `${structuredPreviewTableWidth}px` : 'none' } as CSSProperties}>
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="section-label mb-1">{t('transcript.listTitle')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{structuredPreview ? formatStructuredBlockKindLabel(locale, structuredPreview.kind) : formatStructuredBlockKindLabel(locale, 'default')}</p>
                {structuredPreview && <span className="rounded-full border border-[color:var(--color-border)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('transcript.lineRange', { start: structuredPreview.startLine, end: structuredPreview.endLine })}</span>}
              </div>
              <p className="mt-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('transcript.structuredPreviewHint')}</p>
            </div>
            <div className="flex items-center gap-2">
              <StructuredPreviewTableWidthControl value={structuredPreviewTableWidth} onChange={setStructuredPreviewTableWidth} />
              <ContentCaptureButton
                label={structuredPreviewCaptureLabel}
                status={structuredPreviewCapture.status}
                onCapture={() => {
                  void structuredPreviewCapture.capture()
                }}
              />
              <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onCloseStructuredPreview} title={t('common.close')}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <ZoomPanViewport captureTargetRef={structuredPreviewCapture.targetRef} viewportElementRef={structuredPreviewViewportRef} resetKey={structuredPreviewMarkdown}>
            <div data-capture-surface="structured-preview" className="transcript-preview-zoom-capture">
              <StructuredPreviewMarkdown contentRef={structuredPreviewCapture.contentRef} markdown={structuredPreviewMarkdown} components={structuredPreviewComponents} viewportRootRef={structuredPreviewViewportRef} />
            </div>
          </ZoomPanViewport>
        </div>
      </ModalShell>

      <ModalShell open={Boolean(codePreview)} onClose={onCloseCodePreview} widthClassName="max-w-[min(1280px,calc(100vw-40px))]" baseZIndex={1180} ariaLabel={t('codeMarkdown.previewAria')} overlayClassName="backdrop-blur-0 bg-black/18" panelClassName="code-markdown-code-preview-modal p-4 sm:p-5">
        <div className="relative flex max-h-[min(88vh,980px)] min-h-0 flex-col">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="section-label mb-1">{t('codeWorkspace.markdown')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('codeMarkdown.previewTitle')}</p>
                {codePreview && <span className="rounded-full border border-[color:var(--color-border)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{codePreviewLanguageLabel}</span>}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <ContentCaptureButton
                label={codePreviewCaptureLabel}
                status={codePreviewCapture.status}
                onCapture={() => {
                  void codePreviewCapture.capture()
                }}
              />
              <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onCloseCodePreview} title={t('common.close')}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div ref={codePreviewCapture.targetRef} className="min-h-0 flex-1 overflow-auto rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-background-subtle)]">
            <article ref={codePreviewCapture.contentRef} className="code-markdown-content code-markdown-content--modal code-markdown-code-preview-content px-5 py-6">
              {codePreview ? (
                <SyntaxHighlighter language={codePreview.language} style={effectiveTheme === 'dark' ? oneDark : oneLight} PreTag="div" className="code-markdown-syntax-block code-markdown-syntax-block--modal" customStyle={{ margin: 0, borderRadius: 16, paddingTop: 16 }}>
                  {codePreview.codeText}
                </SyntaxHighlighter>
              ) : null}
            </article>
          </div>
        </div>
      </ModalShell>
    </>
  )
}
