import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { RefObject } from 'react'
import { useI18n } from '../../i18n'

type FilePreviewFindBarProps = {
  inputRef: RefObject<HTMLInputElement>
  query: string
  matchCount: number
  activeIndex: number
  onQueryChange: (query: string) => void
  onNext: () => void
  onPrevious: () => void
  onClose: () => void
}

export function FilePreviewFindBar({ inputRef, query, matchCount, activeIndex, onQueryChange, onNext, onPrevious, onClose }: FilePreviewFindBarProps) {
  const { t } = useI18n()

  return (
    <div className="code-editor-findbar file-preview-findbar" role="search">
      <div className="code-editor-findbar-row">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t('filePreview.findInPreview')}
          className="code-editor-findbar-input"
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.shiftKey) {
              event.preventDefault()
              onPrevious()
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              onNext()
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              onClose()
            }
          }}
        />
        <span className="code-editor-findbar-count">{matchCount > 0 ? `${activeIndex + 1}/${matchCount}` : t('filePreview.noResults')}</span>
        <button type="button" className="code-editor-findbar-icon-btn" onClick={onPrevious} title={t('filePreview.previousMatch')} aria-label={t('filePreview.previousMatch')} disabled={matchCount <= 0}>
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="code-editor-findbar-icon-btn" onClick={onNext} title={t('filePreview.nextMatch')} aria-label={t('filePreview.nextMatch')} disabled={matchCount <= 0}>
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="code-editor-findbar-icon-btn" onClick={onClose} title={t('common.close')} aria-label={t('common.close')}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}
