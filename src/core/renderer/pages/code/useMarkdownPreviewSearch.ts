import { useCallback, useEffect, useRef, useState } from 'react'
import { applyDomTextSearchHighlights as applyPreviewSearchHighlights, clearDomTextSearchHighlights as clearPreviewSearchHighlights, computeDomTextSearchMatches as computePreviewSearchMatches, type DomTextSearchMatch as PreviewSearchMatch } from '../../lib/domTextSearch'

const PREVIEW_SEARCH_HISTORY_LIMIT = 20

export function useMarkdownPreviewSearch(previewScrollRef: React.RefObject<HTMLDivElement>, shouldHandleFindInPreview: boolean, markdownPreviewContent: string) {
  const [previewSearchVisible, setPreviewSearchVisible] = useState(false)
  const [previewSearchQuery, setPreviewSearchQueryState] = useState('')
  const [activePreviewSearchMatchIndex, setActivePreviewSearchMatchIndex] = useState(0)
  const [previewSearchMatches, setPreviewSearchMatches] = useState<PreviewSearchMatch[]>([])
  const previewSearchInputRef = useRef<HTMLInputElement | null>(null)
  const previewSearchHistoryRef = useRef<string[]>([])
  const previewSearchHistoryIndexRef = useRef(-1)
  const previewSearchHistoryDraftRef = useRef('')

  const rememberPreviewSearchQuery = useCallback((query: string) => {
    const normalizedQuery = query.trim()
    if (!normalizedQuery) return
    previewSearchHistoryRef.current = [normalizedQuery, ...previewSearchHistoryRef.current.filter((item) => item !== normalizedQuery)].slice(0, PREVIEW_SEARCH_HISTORY_LIMIT)
  }, [])

  const setPreviewSearchQuery = useCallback((query: string) => {
    previewSearchHistoryIndexRef.current = -1
    previewSearchHistoryDraftRef.current = ''
    setPreviewSearchQueryState(query)
  }, [])

  const closePreviewSearch = useCallback(() => {
    rememberPreviewSearchQuery(previewSearchQuery)
    clearPreviewSearchHighlights()
    setPreviewSearchVisible(false)
    setPreviewSearchQuery('')
    setPreviewSearchMatches([])
    setActivePreviewSearchMatchIndex(0)
  }, [previewSearchQuery, rememberPreviewSearchQuery])

  useEffect(() => {
    return () => {
      clearPreviewSearchHighlights()
    }
  }, [])

  const openPreviewSearch = useCallback(() => {
    if (!shouldHandleFindInPreview) return
    rememberPreviewSearchQuery(previewSearchQuery)

    const previewPane = previewScrollRef.current
    const selection = window.getSelection()
    const selectedText = selection && !selection.isCollapsed && previewPane && selection.anchorNode && selection.focusNode && previewPane.contains(selection.anchorNode) && previewPane.contains(selection.focusNode) ? selection.toString().trim() : ''
    const nextQuery = selectedText || previewSearchQuery || previewSearchHistoryRef.current[0] || ''
    previewSearchHistoryIndexRef.current = -1
    previewSearchHistoryDraftRef.current = ''
    setPreviewSearchQueryState(nextQuery)
    setPreviewSearchVisible(true)
    window.setTimeout(() => {
      const input = previewSearchInputRef.current
      if (!input) return
      input.focus()
      input.select()
    }, 0)
  }, [previewScrollRef, previewSearchQuery, rememberPreviewSearchQuery, shouldHandleFindInPreview])

  const cyclePreviewSearchHistory = useCallback(
    (direction: 'older' | 'newer') => {
      const history = previewSearchHistoryRef.current
      if (history.length === 0) return

      const currentIndex = previewSearchHistoryIndexRef.current
      if (currentIndex === -1) {
        previewSearchHistoryDraftRef.current = previewSearchQuery
      }

      const nextIndex = direction === 'older' ? (currentIndex === -1 ? 0 : Math.min(history.length - 1, currentIndex + 1)) : currentIndex === -1 ? -1 : currentIndex - 1
      previewSearchHistoryIndexRef.current = nextIndex
      setPreviewSearchQueryState(nextIndex === -1 ? previewSearchHistoryDraftRef.current : history[nextIndex])
    },
    [previewSearchQuery],
  )

  const goToPreviewSearchMatchByIndex = useCallback(
    (index: number) => {
      if (previewSearchMatches.length === 0) return
      const normalizedIndex = ((index % previewSearchMatches.length) + previewSearchMatches.length) % previewSearchMatches.length
      const match = previewSearchMatches[normalizedIndex]
      setActivePreviewSearchMatchIndex(normalizedIndex)
      applyPreviewSearchHighlights(previewSearchMatches, normalizedIndex)
      const target = match.range.startContainer.parentElement
      target?.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' })
    },
    [previewSearchMatches],
  )

  const goToNextPreviewSearchMatch = useCallback(() => {
    if (previewSearchMatches.length === 0) return
    goToPreviewSearchMatchByIndex(activePreviewSearchMatchIndex + 1)
  }, [activePreviewSearchMatchIndex, goToPreviewSearchMatchByIndex, previewSearchMatches.length])

  const goToPreviousPreviewSearchMatch = useCallback(() => {
    if (previewSearchMatches.length === 0) return
    goToPreviewSearchMatchByIndex(activePreviewSearchMatchIndex - 1)
  }, [activePreviewSearchMatchIndex, goToPreviewSearchMatchByIndex, previewSearchMatches.length])

  useEffect(() => {
    if (!previewSearchVisible || !shouldHandleFindInPreview) {
      if (!previewSearchVisible) return
      closePreviewSearch()
    }
  }, [closePreviewSearch, previewSearchVisible, shouldHandleFindInPreview])

  useEffect(() => {
    if (!previewSearchVisible) return
    const previewPane = previewScrollRef.current
    if (!previewPane) return

    clearPreviewSearchHighlights()
    const nextMatches = computePreviewSearchMatches(previewPane, previewSearchQuery)
    setPreviewSearchMatches(nextMatches)

    if (nextMatches.length === 0) {
      setActivePreviewSearchMatchIndex(0)
      return
    }

    setActivePreviewSearchMatchIndex((prev) => Math.min(prev, nextMatches.length - 1))
  }, [markdownPreviewContent, previewScrollRef, previewSearchQuery, previewSearchVisible])

  useEffect(() => {
    if (!previewSearchVisible) return
    if (previewSearchMatches.length === 0) return
    const normalizedIndex = ((activePreviewSearchMatchIndex % previewSearchMatches.length) + previewSearchMatches.length) % previewSearchMatches.length
    if (normalizedIndex !== activePreviewSearchMatchIndex) {
      setActivePreviewSearchMatchIndex(normalizedIndex)
      return
    }
    const match = previewSearchMatches[normalizedIndex]
    applyPreviewSearchHighlights(previewSearchMatches, normalizedIndex)
    const target = match.range.startContainer.parentElement
    target?.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' })
  }, [activePreviewSearchMatchIndex, previewSearchMatches, previewSearchVisible])

  return {
    previewSearchVisible,
    previewSearchQuery,
    setPreviewSearchQuery,
    cyclePreviewSearchHistory,
    activePreviewSearchMatchIndex,
    setActivePreviewSearchMatchIndex,
    previewSearchMatches,
    previewSearchInputRef,
    closePreviewSearch,
    openPreviewSearch,
    goToNextPreviewSearchMatch,
    goToPreviousPreviewSearchMatch,
  }
}
