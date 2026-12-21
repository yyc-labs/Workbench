import { X } from 'lucide-react'
import type { Components } from 'react-markdown'
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { ContentCaptureButton } from '../../components/ContentCaptureButton'
import { ModalShell } from '../../components/ModalShell'
import { type StructuredPreviewCaptureState, StructuredPreviewLightbox } from '../../components/StructuredPreviewLightbox'
import type { InterpolationValues, MessageKey, ResolvedLocale, SettingsSectionMessageKey } from '../../i18n/messages'
import type { MarkdownCodeBlockExpandPayload, MarkdownStructuredBlockClickPayload } from '../code/code.markdown'

export type TranscriptStructuredPreviewState = {
  kind: MarkdownStructuredBlockClickPayload['kind']
  startLine: number
  endLine: number
  markdown: string
}

export type TranscriptCodePreviewState = MarkdownCodeBlockExpandPayload

type TranscriptPreviewModalsProps = {
  structuredPreview: TranscriptStructuredPreviewState | null
  codePreview: TranscriptCodePreviewState | null
  structuredPreviewMarkdown: string
  structuredPreviewComponents: Components
  structuredPreviewCapture: StructuredPreviewCaptureState
  structuredPreviewCaptureLabel: string
  codePreviewCapture: StructuredPreviewCaptureState
  codePreviewCaptureLabel: string
  codePreviewLanguageLabel: string
  effectiveTheme: 'light' | 'dark'
  locale: ResolvedLocale
  t: (key: MessageKey | SettingsSectionMessageKey, values?: InterpolationValues) => string
  formatStructuredBlockKindLabel: (locale: ResolvedLocale, value: string) => string
  onCloseStructuredPreview: () => void
  onCloseCodePreview: () => void
}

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
  return (
    <>
      <StructuredPreviewLightbox
        open={Boolean(structuredPreview)}
        onClose={onCloseStructuredPreview}
        baseZIndex={1180}
        title={structuredPreview ? formatStructuredBlockKindLabel(locale, structuredPreview.kind) : formatStructuredBlockKindLabel(locale, 'default')}
        lineRangeLabel={structuredPreview ? t('transcript.lineRange', { start: structuredPreview.startLine, end: structuredPreview.endLine }) : null}
        hint={t('transcript.structuredPreviewHint')}
        ariaLabel={t('transcript.structuredPreview')}
        markdown={structuredPreviewMarkdown}
        components={structuredPreviewComponents}
        capture={structuredPreviewCapture}
        captureLabel={structuredPreviewCaptureLabel}
      />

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
