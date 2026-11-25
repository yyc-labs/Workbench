import { Check, Copy, RefreshCw } from 'lucide-react'
import type { InterpolationValues, MessageKey } from '../i18n/messages'

type ContentCaptureButtonProps = {
  label: string
  status: 'idle' | 'running' | 'success' | 'error'
  onCapture: () => void
}

export function getContentCaptureLabel(status: 'idle' | 'running' | 'success' | 'error', t: (key: MessageKey, values?: InterpolationValues) => string): string {
  return status === 'running' ? t('transcript.copyStructuredPreviewImageRunning') : status === 'success' ? t('transcript.copyStructuredPreviewImageCopied') : status === 'error' ? t('transcript.copyStructuredPreviewImageFailed') : t('transcript.copyStructuredPreviewImage')
}

export function ContentCaptureButton({ label, status, onCapture }: ContentCaptureButtonProps) {
  return (
    <button
      type="button"
      className={`quiet-control inline-flex h-8 items-center gap-1.5 rounded-full border-0 px-3 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        status === 'success' ? 'text-[color:var(--color-success)]' : status === 'error' ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-foreground)]'
      }`}
      onClick={onCapture}
      title={label}
      disabled={status === 'running'}
    >
      {status === 'running' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : status === 'success' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      <span>{label}</span>
    </button>
  )
}
