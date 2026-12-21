import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from '../components/ui/toast'
import { useI18n } from '../i18n'
import { captureScrollableContentToClipboard, STRUCTURED_CAPTURE_BODY_CLASS } from '../lib/scrollableContentCapture'

type CaptureStatus = 'idle' | 'running' | 'success' | 'error'

// Blocks deferred by MarkdownPreviewVisibilityProvider (structured divs,
// mermaid SVGs, images) must exist before the pixel-grab loop scrolls through
// the surface, otherwise the screenshot stitches in skeletons.
const CAPTURE_DEFERRED_READY_SELECTOR = ['.code-markdown-visibility-placeholder', '.code-markdown-mermaid-loading', '.code-markdown-image-placeholder', '[aria-busy="true"]'].join(', ')
const CAPTURE_PREPARE_POLL_MS = 120
const CAPTURE_PREPARE_TIMEOUT_MS = 5_000

function hasDeferredMarkdownRender(scope: HTMLElement): boolean {
  return Boolean(scope.querySelector(CAPTURE_DEFERRED_READY_SELECTOR))
}

async function waitForDeferredMarkdownRender(scope: HTMLElement | null): Promise<void> {
  if (!scope || !hasDeferredMarkdownRender(scope)) return
  const deadline = Date.now() + CAPTURE_PREPARE_TIMEOUT_MS
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, CAPTURE_PREPARE_POLL_MS))
    if (!hasDeferredMarkdownRender(scope)) return
  }
  // Timed out (e.g. a very slow mermaid queue): capture whatever rendered so
  // the button still produces an image instead of failing outright.
}

export function useScrollableContentCapture() {
  const { t } = useI18n()
  const targetRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLElement | null>(null)
  const [status, setStatus] = useState<CaptureStatus>('idle')
  const resetTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current)
        resetTimerRef.current = null
      }
    }
  }, [])

  const capture = useCallback(async () => {
    const target = targetRef.current
    if (!target || status === 'running') return false

    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }

    setStatus('running')

    try {
      // Promote lazily rendered blocks first (the visibility provider honors
      // this body class), then let the pixel pipeline run on the full DOM.
      document.body.classList.add(STRUCTURED_CAPTURE_BODY_CLASS)
      try {
        await waitForDeferredMarkdownRender(contentRef.current ?? target)
      } finally {
        document.body.classList.remove(STRUCTURED_CAPTURE_BODY_CLASS)
      }

      await captureScrollableContentToClipboard(target, {
        contentElement: contentRef.current,
      })
      setStatus('success')
      toast.success(t('transcript.copyStructuredPreviewImageCopied'))
      resetTimerRef.current = window.setTimeout(() => {
        setStatus('idle')
        resetTimerRef.current = null
      }, 1600)
      return true
    } catch {
      setStatus('error')
      toast.error(t('transcript.copyStructuredPreviewImageFailed'))
      resetTimerRef.current = window.setTimeout(() => {
        setStatus('idle')
        resetTimerRef.current = null
      }, 2200)
      return false
    }
  }, [status, t])

  return {
    capture,
    contentRef,
    status,
    targetRef,
  }
}
