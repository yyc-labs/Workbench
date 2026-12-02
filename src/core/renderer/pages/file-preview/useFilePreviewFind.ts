import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { applyDomTextSearchHighlights, clearDomTextSearchHighlights, computeDomTextSearchMatches, type DomTextSearchMatch } from '../../lib/domTextSearch'

/** 当前内容面的查找方式：DOM 高亮、textarea 选区定位、Monaco 自带查找、无需查找。 */
export type FilePreviewFindTarget = 'dom' | 'textarea' | 'monaco' | 'none'

type TextareaMatch = {
  start: number
  end: number
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function computeTextareaMatches(value: string, query: string): TextareaMatch[] {
  const normalizedQuery = query.trim()
  if (!normalizedQuery || !value) return []
  const matcher = new RegExp(escapeRegExp(normalizedQuery), 'gi')
  const matches: TextareaMatch[] = []
  while (matcher.lastIndex <= value.length) {
    const next = matcher.exec(value)
    if (!next) break
    if (!next[0]) {
      matcher.lastIndex = next.index + 1
      continue
    }
    matches.push({ start: next.index, end: next.index + next[0].length })
  }
  return matches
}

function normalizeMatchIndex(index: number, count: number): number {
  if (count <= 0) return 0
  return ((index % count) + count) % count
}

type UseFilePreviewFindOptions = {
  target: FilePreviewFindTarget
  getDomRoot: () => HTMLElement | null
  value: string
  textareaRef: RefObject<HTMLTextAreaElement | null>
  openEditorFind: () => void
}

export function useFilePreviewFind({ target, getDomRoot, value, textareaRef, openEditorFind }: UseFilePreviewFindOptions) {
  const [visible, setVisible] = useState(false)
  const [query, setQueryState] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [domMatches, setDomMatches] = useState<DomTextSearchMatch[]>([])
  const [textareaMatches, setTextareaMatches] = useState<TextareaMatch[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)
  const queryRef = useRef(query)
  queryRef.current = query
  const lastComputedQueryRef = useRef<string | null>(null)

  const matchCount = target === 'textarea' ? textareaMatches.length : domMatches.length

  const close = useCallback(() => {
    clearDomTextSearchHighlights()
    lastComputedQueryRef.current = null
    setVisible(false)
    setActiveIndex(0)
    setDomMatches([])
    setTextareaMatches([])
  }, [])

  const open = useCallback(() => {
    if (target === 'none') return
    if (target === 'monaco') {
      openEditorFind()
      return
    }

    let seed = queryRef.current
    if (target === 'dom') {
      const root = getDomRoot()
      const selection = window.getSelection()
      const selectedText = selection && !selection.isCollapsed && root && selection.anchorNode && root.contains(selection.anchorNode) && selection.focusNode && root.contains(selection.focusNode) ? selection.toString().trim() : ''
      if (selectedText) seed = selectedText
    } else {
      const textarea = textareaRef.current
      if (textarea && textarea.selectionStart !== textarea.selectionEnd) {
        const selectedText = value.slice(textarea.selectionStart, textarea.selectionEnd).trim()
        if (selectedText && !selectedText.includes('\n')) seed = selectedText
      }
    }

    setQueryState(seed)
    setVisible(true)
    window.setTimeout(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.select()
    }, 0)
  }, [getDomRoot, openEditorFind, target, textareaRef, value])

  const setQuery = useCallback((nextQuery: string) => {
    setQueryState(nextQuery)
  }, [])

  const goTo = useCallback(
    (delta: number) => {
      setActiveIndex((prev) => normalizeMatchIndex(prev + delta, target === 'textarea' ? textareaMatches.length : domMatches.length))
    },
    [domMatches.length, target, textareaMatches.length],
  )

  const goToNext = useCallback(() => goTo(1), [goTo])
  const goToPrevious = useCallback(() => goTo(-1), [goTo])

  // 查询或内容变化：重算命中；查询变化从第一个重新开始，内容变化则夹取当前下标。
  useEffect(() => {
    if (!visible) {
      lastComputedQueryRef.current = null
      return
    }
    const queryChanged = lastComputedQueryRef.current !== query
    lastComputedQueryRef.current = query

    if (target === 'dom') {
      const root = getDomRoot()
      clearDomTextSearchHighlights()
      const nextMatches = root ? computeDomTextSearchMatches(root, query) : []
      setDomMatches(nextMatches)
      setActiveIndex((prev) => (queryChanged ? 0 : normalizeMatchIndex(prev, nextMatches.length)))
      return
    }
    if (target === 'textarea') {
      const nextMatches = computeTextareaMatches(value, query)
      setTextareaMatches(nextMatches)
      setActiveIndex((prev) => (queryChanged ? 0 : normalizeMatchIndex(prev, nextMatches.length)))
    }
  }, [getDomRoot, query, target, value, visible])

  useEffect(() => {
    if (!visible || target !== 'dom') return
    if (domMatches.length === 0) return
    const normalizedIndex = normalizeMatchIndex(activeIndex, domMatches.length)
    if (normalizedIndex !== activeIndex) {
      setActiveIndex(normalizedIndex)
      return
    }
    applyDomTextSearchHighlights(domMatches, normalizedIndex)
    const matchElement = domMatches[normalizedIndex].range.startContainer.parentElement
    matchElement?.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' })
  }, [activeIndex, domMatches, target, visible])

  useEffect(() => {
    if (!visible || target !== 'textarea') return
    if (textareaMatches.length === 0) return
    const normalizedIndex = normalizeMatchIndex(activeIndex, textareaMatches.length)
    if (normalizedIndex !== activeIndex) {
      setActiveIndex(normalizedIndex)
      return
    }
    const textarea = textareaRef.current
    if (!textarea) return
    // 用户正在源码框里编辑时不要抢选区，只有从查找框跳转时才定位。
    if (document.activeElement === textarea) return
    const match = textareaMatches[normalizedIndex]
    textarea.setSelectionRange(match.start, match.end)
    if (document.activeElement !== inputRef.current) {
      textarea.focus()
      inputRef.current?.focus()
      return
    }
    // 查找框仍有焦点时不能用 focus 滚动，按行高估算并把命中放到可视区中部。
    const lineHeight = Number.parseFloat(window.getComputedStyle(textarea).lineHeight) || 24
    const lineIndex = value.slice(0, match.start).split('\n').length - 1
    textarea.scrollTop = Math.max(0, lineIndex * lineHeight - textarea.clientHeight / 2)
  }, [activeIndex, target, textareaMatches, textareaRef, value, visible])

  useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close, visible])

  useEffect(() => {
    return () => {
      clearDomTextSearchHighlights()
    }
  }, [])

  return {
    findVisible: visible,
    findQuery: query,
    setFindQuery: setQuery,
    findMatchCount: matchCount,
    activeFindMatchIndex: activeIndex,
    findInputRef: inputRef,
    openFind: open,
    closeFind: close,
    goToNextFindMatch: goToNext,
    goToPreviousFindMatch: goToPrevious,
  }
}
