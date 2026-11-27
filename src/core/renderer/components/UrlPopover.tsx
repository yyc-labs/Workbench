import { Check, ChevronDown, Copy, Ellipsis, ExternalLink, KeyRound, Link2, RefreshCw, Terminal, UserRound } from 'lucide-react'
import { Fragment, type MutableRefObject, type MouseEvent as ReactMouseEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { copyTextToClipboard } from '../pages/code/code.clipboard'
import { UrlPopoverItemDetailCard } from './UrlPopoverItemDetailCard'

interface UrlPopoverProps {
  urls?: string[]
  items?: UrlPopoverItem[]
  tagOptions?: ReadonlyArray<{ value: string; label: string }>
  children: React.ReactNode
  /** Stacking layer for the popover surface (default 9999, matching the original CSS). */
  zIndex?: number
  /** 即使只有 1 个条目也显示弹出层(默认需 2 个以上才会弹出)。 */
  forcePopover?: boolean
  /** 追加到触发容器上的 className。 */
  triggerClassName?: string
  /** 点击条目后立即关闭弹出层（默认 false，保持既有 hover 交互）。 */
  closeOnSelect?: boolean
  /** 搜索框占位文案（默认 common.searchLinks）。 */
  searchPlaceholder?: string
  /** 打开链接管理弹窗（详情浮层「管理链接」动作触发；由 ProjectLinksTrigger 透传） */
  onOpenManager?: () => void
  /** 触发下方可用高度不足（<200px）时拆成两张卡：搜索栏留在 trigger 下方，链接列表移到 trigger 上方（仅首页项目卡片开启）。 */
  splitWhenShort?: boolean
  /** 按 label 分组渲染：同名条目收成一组，组头是来源标签，条目行只显示 URL（用于一键启动的运行链接）。 */
  groupByLabel?: boolean
}

export type UrlPopoverItem = {
  url: string
  label: string
  tag?: string
  tagLabel?: string
  onOpen?: () => void | Promise<void>
  kind?: 'url' | 'ssh'
  description?: string
  copyValue?: string
  copyLabel?: string
  copyValueResolver?: () => Promise<string>
  credentialActions?: ReadonlyArray<UrlPopoverCredentialAction>
  /** 备注（#6 详情浮层展示）；来自 ProjectDocLink.note */
  note?: string
  /** 来源（#7 共享库徽标）；私有项不传 */
  source?: 'private' | 'shared'
  /** 所属共享组 id（source === 'shared' 时有值） */
  sharedGroupId?: string
}
type UrlPopoverEntry = UrlPopoverItem
type PreparedUrlPopoverEntry = UrlPopoverEntry & {
  key: string
  normalizedLabel: string
  normalizedUrl: string
  normalizedDescription: string
  normalizedTag: string
  normalizedTagLabel: string
  searchText: string
}

type UrlPopoverCategoryOption = {
  value: string
  label: string
}

export type UrlPopoverCredentialAction = {
  key: string
  label: string
  onCopy: () => Promise<boolean>
  icon?: 'account' | 'password'
}

type UrlPopoverItemActionsMenuProps = {
  entryKey: string
  actions: ReadonlyArray<UrlPopoverCredentialAction>
  copiedActionKey: string | null
  onCopyAction: (entryKey: string, action: UrlPopoverCredentialAction) => void
  floatingMenuRef: MutableRefObject<HTMLDivElement | null>
  onOpenChange?: (open: boolean) => void
  zIndex?: number
}

function UrlPopoverItemActionsMenu({ entryKey, actions, copiedActionKey, onCopyAction, floatingMenuRef, onOpenChange, zIndex = 10011 }: UrlPopoverItemActionsMenuProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const previousOpenRef = useRef(open)
  const [menuLayout, setMenuLayout] = useState({ top: 0, left: 0, width: 0, maxHeight: 220 })

  const isWithinMenuArea = (target: EventTarget | null) => target instanceof Node && Boolean(containerRef.current?.contains(target) || floatingMenuRef.current?.contains(target))

  const updateMenuLayout = () => {
    if (!triggerRef.current) return

    const rect = triggerRef.current.getBoundingClientRect()
    const viewportPadding = 12
    const triggerGap = 6
    const menuWidth = 156
    const idealMaxHeight = 220
    const estimatedItemHeight = 28
    const menuVerticalPadding = 8
    const desiredMenuHeight = Math.min(idealMaxHeight, actions.length * estimatedItemHeight + menuVerticalPadding)
    const preferredTop = rect.bottom + triggerGap
    const availableBelow = window.innerHeight - preferredTop - viewportPadding
    const availableAbove = rect.top - triggerGap - viewportPadding
    const shouldOpenUpward = availableBelow < desiredMenuHeight && availableAbove > availableBelow
    const maxHeight = Math.max(56, Math.min(idealMaxHeight, shouldOpenUpward ? availableAbove : availableBelow))
    const renderedHeight = Math.min(desiredMenuHeight, maxHeight)
    const top = shouldOpenUpward ? Math.max(viewportPadding, rect.top - triggerGap - renderedHeight) : Math.max(viewportPadding, Math.min(rect.bottom + triggerGap, window.innerHeight - viewportPadding - renderedHeight))
    const left = Math.max(viewportPadding, Math.min(rect.right - menuWidth, window.innerWidth - viewportPadding - menuWidth))

    setMenuLayout({ top, left, width: menuWidth, maxHeight })
  }

  useEffect(() => {
    if (!open) return

    updateMenuLayout()

    const handlePointerDown = (event: globalThis.MouseEvent) => {
      const target = event.target
      if (!isWithinMenuArea(target)) setOpen(false)
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }

    const handleResize = () => {
      updateMenuLayout()
    }

    const handleScroll = () => {
      setOpen(false)
    }

    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleEscape)
    window.addEventListener('resize', handleResize)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleEscape)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [open])

  useEffect(() => {
    if (previousOpenRef.current === open) return
    previousOpenRef.current = open
    onOpenChange?.(open)
    if (!open) {
      floatingMenuRef.current = null
    }
  }, [floatingMenuRef, onOpenChange, open])

  useEffect(() => {
    return () => {
      onOpenChange?.(false)
      floatingMenuRef.current = null
    }
  }, [floatingMenuRef, onOpenChange])

  if (actions.length === 0) return null

  const resolveIcon = (icon: UrlPopoverCredentialAction['icon']) => {
    if (icon === 'password') return <KeyRound className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
    return <UserRound className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
          open ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] opacity-0 hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] group-hover/item:opacity-100 focus-visible:opacity-100'
        }`}
        title={t('common.moreActions')}
        aria-label={t('common.moreActions')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation()
          if (!open) updateMenuLayout()
          setOpen((prev) => !prev)
        }}
      >
        <Ellipsis className="h-3.5 w-3.5" />
      </button>

      {open &&
        createPortal(
          <div
            ref={(node) => {
              floatingMenuRef.current = node
            }}
            className="fixed overflow-hidden rounded-[14px]"
            style={{
              top: menuLayout.top,
              left: menuLayout.left,
              width: menuLayout.width,
              zIndex,
              background: 'var(--color-popover)',
              border: '1px solid var(--color-border)',
              boxShadow: 'var(--shadow-popover)',
              backdropFilter: 'saturate(145%) blur(14px)',
              WebkitBackdropFilter: 'saturate(145%) blur(14px)',
            }}
            role="menu"
            aria-label={t('common.moreActions')}
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.stopPropagation()
            }}
            onContextMenu={(event) => {
              event.preventDefault()
            }}
          >
            <div className="overflow-auto p-1" style={{ maxHeight: menuLayout.maxHeight }}>
              {actions.map((action) => {
                const actionKey = `${entryKey}:${action.key}`
                const isCopied = copiedActionKey === actionKey
                return (
                  <button
                    key={action.key}
                    type="button"
                    className={`flex w-full items-center justify-between rounded-[10px] px-2.5 py-1.5 text-left text-xs outline-none transition-colors focus-visible:outline-none ${
                      isCopied ? 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]' : 'text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
                    }`}
                    role="menuitem"
                    onClick={() => {
                      onCopyAction(entryKey, action)
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 truncate">
                      {resolveIcon(action.icon)}
                      <span className="truncate">{isCopied ? t('common.copied') : action.label}</span>
                    </span>
                    {isCopied ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Copy className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />}
                  </button>
                )
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}

type UrlPopoverCategorySelectProps = {
  value: string
  options: ReadonlyArray<UrlPopoverCategoryOption>
  onChange: (value: string) => void
  floatingMenuRef: MutableRefObject<HTMLDivElement | null>
  onOpenChange?: (open: boolean) => void
  zIndex?: number
}

function UrlPopoverCategorySelect({ value, options, onChange, floatingMenuRef, onOpenChange, zIndex = 10010 }: UrlPopoverCategorySelectProps) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previousOpenRef = useRef(open)
  const [menuLayout, setMenuLayout] = useState({ top: 0, left: 0, width: 0, maxHeight: 220 })
  const selectedOption = options.find((option) => option.value === value) ?? options[0]

  const clearCloseTimer = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const isWithinSelectArea = (target: EventTarget | null) => target instanceof Node && Boolean(containerRef.current?.contains(target) || floatingMenuRef.current?.contains(target))

  const scheduleClose = () => {
    clearCloseTimer()
    closeTimerRef.current = setTimeout(() => {
      const activeEl = document.activeElement
      if (isWithinSelectArea(activeEl)) return
      setOpen(false)
    }, 120)
  }

  const updateMenuLayout = () => {
    if (!triggerRef.current) return

    const rect = triggerRef.current.getBoundingClientRect()
    const viewportPadding = 12
    const triggerGap = 6
    const idealMaxHeight = 240
    const width = rect.width
    const preferredTop = rect.bottom + triggerGap
    const availableBelow = window.innerHeight - preferredTop - viewportPadding
    const availableAbove = rect.top - triggerGap - viewportPadding
    const shouldOpenUpward = availableBelow < 120 && availableAbove > availableBelow
    const maxHeight = Math.max(96, Math.min(idealMaxHeight, shouldOpenUpward ? availableAbove : availableBelow))
    const top = shouldOpenUpward ? Math.max(viewportPadding, rect.top - triggerGap - maxHeight) : rect.bottom + triggerGap
    const left = Math.max(viewportPadding, Math.min(rect.left, window.innerWidth - viewportPadding - width))

    setMenuLayout({ top, left, width, maxHeight })
  }

  useEffect(() => {
    if (!open) return

    updateMenuLayout()

    const handlePointerDown = (event: globalThis.MouseEvent) => {
      const target = event.target
      if (!isWithinSelectArea(target)) setOpen(false)
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }

    const handleReposition = () => {
      updateMenuLayout()
    }

    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleEscape)
    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleEscape)
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
    }
  }, [open])

  useEffect(() => {
    if (previousOpenRef.current === open) return
    previousOpenRef.current = open
    onOpenChange?.(open)
    if (!open) {
      floatingMenuRef.current = null
      clearCloseTimer()
    }
  }, [floatingMenuRef, onOpenChange, open])

  useEffect(() => {
    return () => {
      floatingMenuRef.current = null
      clearCloseTimer()
    }
  }, [floatingMenuRef])

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        className="quiet-control flex h-8 w-full items-center justify-between rounded-full border-0 px-3 text-left text-xs text-[color:var(--color-foreground)] outline-none transition-colors hover:border-[color:var(--color-border-hover)] focus-visible:ring-2 focus-visible:ring-ring"
        aria-haspopup="listbox"
        aria-expanded={open}
        onMouseEnter={() => {
          clearCloseTimer()
          if (!open) updateMenuLayout()
          setOpen(true)
        }}
        onMouseLeave={(event) => {
          if (isWithinSelectArea(event.relatedTarget)) return
          scheduleClose()
        }}
        onFocus={() => {
          clearCloseTimer()
        }}
        onBlur={(event) => {
          if (isWithinSelectArea(event.relatedTarget)) return
          scheduleClose()
        }}
        onClick={() => {
          if (!open) updateMenuLayout()
          setOpen((prev) => !prev)
        }}
      >
        <span className="truncate">{selectedOption?.label}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open &&
        createPortal(
          <div
            ref={(node) => {
              floatingMenuRef.current = node
            }}
            className="surface-card fixed overflow-hidden rounded-[14px]"
            style={{
              top: menuLayout.top,
              left: menuLayout.left,
              width: menuLayout.width,
              zIndex,
            }}
            role="listbox"
            aria-label={selectedOption?.label}
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
            onMouseEnter={() => {
              clearCloseTimer()
            }}
            onMouseLeave={(event) => {
              if (isWithinSelectArea(event.relatedTarget)) return
              scheduleClose()
            }}
            onFocusCapture={() => {
              clearCloseTimer()
            }}
            onBlurCapture={() => {
              window.setTimeout(() => {
                const activeEl = document.activeElement
                if (isWithinSelectArea(activeEl)) return
                scheduleClose()
              }, 0)
            }}
          >
            <div className="overflow-auto p-1" style={{ maxHeight: menuLayout.maxHeight }}>
              {options.map((option) => {
                const selected = option.value === value
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`flex w-full items-center justify-between rounded-[10px] px-2.5 py-1.5 text-left text-xs outline-none transition-colors focus-visible:outline-none ${
                      selected ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
                    }`}
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onChange(option.value)
                      setOpen(false)
                    }}
                  >
                    <span className="truncate">{option.label}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />}
                  </button>
                )
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}

function isFuzzySubsequence(query: string, candidate: string): boolean {
  if (!query) return true
  let queryIndex = 0
  for (let i = 0; i < candidate.length && queryIndex < query.length; i += 1) {
    if (candidate[i] === query[queryIndex]) {
      queryIndex += 1
    }
  }
  return queryIndex === query.length
}

export async function openUrlPopoverItem(entry: UrlPopoverItem): Promise<void> {
  if (entry.onOpen) {
    await entry.onOpen()
    return
  }
  await window.electronAPI.openExternal(entry.url)
}

export function UrlPopover({ urls, items, tagOptions, children, zIndex = 9999, forcePopover = false, triggerClassName, closeOnSelect = false, searchPlaceholder, onOpenManager, splitWhenShort = false, groupByLabel = false }: UrlPopoverProps) {
  const { t } = useI18n()
  const [show, setShow] = useState(false)
  const [layout, setLayout] = useState({ top: 0, left: 0, maxHeight: 320, width: 300, split: false, listMaxHeight: 320, listBottom: 0 })
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copiedCredentialKey, setCopiedCredentialKey] = useState<string | null>(null)
  const [openingEntryKey, setOpeningEntryKey] = useState<string | null>(null)
  const [credentialMenuOpen, setCredentialMenuOpen] = useState(false)
  const [detailCard, setDetailCard] = useState<{ x: number; y: number; entry: PreparedUrlPopoverEntry } | null>(null)
  const [query, setQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [activeEntryIndex, setActiveEntryIndex] = useState(0)
  const triggerRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const listCardRef = useRef<HTMLDivElement>(null)
  const categoryMenuRef = useRef<HTMLDivElement | null>(null)
  const itemActionsMenuRef = useRef<HTMLDivElement | null>(null)
  const detailCardRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const entryRefs = useRef<Array<HTMLDivElement | null>>([])
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedCredentialTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverStateRef = useRef({ trigger: false, popover: false })
  const focusWithinRef = useRef(false)
  const entries = useMemo<UrlPopoverEntry[]>(() => (items && items.length > 0 ? items : (urls ?? []).map((url) => ({ url, label: url }))), [items, urls])
  const preparedEntries = useMemo<PreparedUrlPopoverEntry[]>(
    () =>
      entries.map((entry) => {
        const normalizedLabel = entry.label.toLowerCase()
        const normalizedUrl = entry.url.toLowerCase()
        const normalizedDescription = (entry.description ?? '').toLowerCase()
        const normalizedTag = (entry.tag ?? '').toLowerCase()
        const normalizedTagLabel = (entry.tagLabel ?? '').toLowerCase()
        return {
          ...entry,
          key: `${entry.label}:${entry.url}`,
          normalizedLabel,
          normalizedUrl,
          normalizedDescription,
          normalizedTag,
          normalizedTagLabel,
          searchText: `${normalizedLabel} ${normalizedUrl} ${normalizedDescription} ${normalizedTag} ${normalizedTagLabel}`,
        }
      }),
    [entries],
  )
  const hasPopover = preparedEntries.length > 1 || (forcePopover && preparedEntries.length > 0)
  const showCategorySelect = Boolean(tagOptions && tagOptions.length > 0)
  const hasSshEntries = preparedEntries.some((e) => e.kind === 'ssh')
  const hasTagEntries = preparedEntries.some((e) => e.tag)
  const hasUncategorized = hasTagEntries && preparedEntries.some((e) => !e.tag)
  const categoryOptions = useMemo<UrlPopoverCategoryOption[]>(() => {
    if (!showCategorySelect) return []

    const options: UrlPopoverCategoryOption[] = [{ value: 'all', label: t('common.allCategories') }]

    if (hasSshEntries) {
      options.push({ value: 'ssh', label: t('common.sshConnections') })
    }

    if (hasUncategorized) {
      options.push({ value: 'uncategorized', label: t('common.uncategorized') })
    }

    for (const option of tagOptions ?? []) {
      options.push({
        value: option.value,
        label: option.label,
      })
    }

    return options
  }, [hasSshEntries, hasUncategorized, showCategorySelect, t, tagOptions])
  const categoryFilteredEntries = useMemo(() => {
    if (selectedCategory === 'all') return preparedEntries
    if (selectedCategory === 'ssh') return preparedEntries.filter((e) => e.kind === 'ssh')
    if (selectedCategory === 'uncategorized') return preparedEntries.filter((e) => !e.tag)
    return preparedEntries.filter((e) => e.tag === selectedCategory)
  }, [selectedCategory, preparedEntries])
  const normalizedQuery = query.trim().toLowerCase()
  const deferredQuery = useDeferredValue(normalizedQuery)
  const filteredEntries = useMemo(() => {
    if (!deferredQuery) return categoryFilteredEntries

    return categoryFilteredEntries.filter((entry) => {
      if (entry.searchText.includes(deferredQuery)) return true
      return isFuzzySubsequence(deferredQuery, entry.normalizedLabel) || isFuzzySubsequence(deferredQuery, entry.normalizedUrl) || isFuzzySubsequence(deferredQuery, entry.normalizedDescription) || isFuzzySubsequence(deferredQuery, entry.normalizedTag) || isFuzzySubsequence(deferredQuery, entry.normalizedTagLabel)
    })
  }, [deferredQuery, categoryFilteredEntries])
  // 分组模式：连续同 label 的条目归为一组，组头只在首次出现处渲染，并统计组内条数。
  // 必须在 `if (!hasPopover) return` 之前，否则条目数跨过阈值时会改变 hook 数量。
  const groupedEntries = useMemo(
    () =>
      filteredEntries.map((entry, index) => {
        const previous = filteredEntries[index - 1]
        const isGroupStart = !previous || previous.label !== entry.label
        let groupSize = 1
        if (isGroupStart) {
          for (let next = index + 1; next < filteredEntries.length && filteredEntries[next].label === entry.label; next += 1) {
            groupSize += 1
          }
        }
        return { entry, index, isGroupStart, groupSize }
      }),
    [filteredEntries],
  )
  const activeEntryIndexResolved = filteredEntries.length === 0 ? -1 : Math.min(Math.max(activeEntryIndex, 0), filteredEntries.length - 1)
  const activeEntry = activeEntryIndexResolved >= 0 ? filteredEntries[activeEntryIndexResolved] : null

  const handleChangeCategory = (value: string) => {
    setSelectedCategory(value)
    setActiveEntryIndex(0)
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
  }

  const handleCategorySelectOpenChange = (open: boolean) => {
    if (open) {
      clearHideTimer()
      return
    }
    scheduleHide({ forceClose: true })
  }

  const updatePos = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect()
      const viewportPadding = 12
      const triggerGap = 6
      const minVisibleHeight = 160
      const maxPopoverHeight = 440
      const idealPopoverWidth = 300
      const availableWidth = window.innerWidth - viewportPadding * 2
      const width = availableWidth > 220 ? Math.min(idealPopoverWidth, availableWidth) : availableWidth

      const splitHeightThreshold = 200
      const searchCardHeight = 56
      const preferredTop = rect.bottom + triggerGap
      const left = Math.max(viewportPadding, Math.min(rect.left, window.innerWidth - viewportPadding - width))

      // 开启拆分且触发下方可用高度不足时，拆成两张卡：搜索栏留在下方，链接列表移到 trigger 上方。
      const availableBelow = window.innerHeight - preferredTop - viewportPadding
      const split = splitWhenShort && availableBelow < splitHeightThreshold
      const highestTopForMinHeight = window.innerHeight - viewportPadding - minVisibleHeight
      const top = split ? Math.max(viewportPadding, Math.min(preferredTop, window.innerHeight - viewportPadding - searchCardHeight)) : Math.max(viewportPadding, Math.min(preferredTop, highestTopForMinHeight))
      const availableHeight = window.innerHeight - top - viewportPadding
      const maxHeight = Math.max(96, Math.min(maxPopoverHeight, availableHeight))
      const availableAbove = rect.top - triggerGap - viewportPadding
      const listMaxHeight = Math.max(96, Math.min(maxPopoverHeight, availableAbove))
      const listBottom = window.innerHeight - (rect.top - triggerGap)

      setLayout({ top, left, maxHeight, width, split, listMaxHeight, listBottom })
    }
  }

  const clearHideTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const closePopover = ({ blur = false }: { blur?: boolean } = {}) => {
    clearHideTimer()
    if (blur) {
      const activeEl = document.activeElement
      if (activeEl instanceof HTMLElement && (popoverRef.current?.contains(activeEl) || listCardRef.current?.contains(activeEl))) {
        activeEl.blur()
      }
    }
    focusWithinRef.current = false
    hoverStateRef.current = { trigger: false, popover: false }
    setShow(false)
  }

  const isWithinInteractiveArea = (target: EventTarget | null) =>
    target instanceof Node && Boolean(triggerRef.current?.contains(target) || popoverRef.current?.contains(target) || listCardRef.current?.contains(target) || categoryMenuRef.current?.contains(target) || itemActionsMenuRef.current?.contains(target) || detailCardRef.current?.contains(target))

  const hasSearchText = () => query.trim().length > 0
  const hasSelectedCategory = () => selectedCategory !== 'all'

  const scheduleHide = ({ forceClose }: { forceClose?: boolean } = {}) => {
    clearHideTimer()
    timerRef.current = setTimeout(() => {
      if (forceClose && (hasSearchText() || hasSelectedCategory())) return
      if (!forceClose && focusWithinRef.current) return
      if (credentialMenuOpen) return
      if (detailCard) return
      const activeEl = document.activeElement
      if (activeEl instanceof HTMLElement && (categoryMenuRef.current?.contains(activeEl) || itemActionsMenuRef.current?.contains(activeEl))) return
      if (hoverStateRef.current.trigger || hoverStateRef.current.popover) return
      closePopover({ blur: Boolean(forceClose) })
    }, 150)
  }

  const handleTriggerEnter = () => {
    hoverStateRef.current.trigger = true
    clearHideTimer()
    updatePos()
    setShow(true)
  }

  const handleTriggerLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.trigger = false
    if (isWithinInteractiveArea(event.relatedTarget)) return
    scheduleHide({ forceClose: true })
  }

  const handlePopoverEnter = () => {
    hoverStateRef.current.popover = true
    clearHideTimer()
  }

  const handlePopoverLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.popover = false
    if (isWithinInteractiveArea(event.relatedTarget)) return
    scheduleHide({ forceClose: true })
  }

  const handlePopoverFocusCapture = () => {
    focusWithinRef.current = true
    clearHideTimer()
  }

  const handlePopoverBlurCapture = () => {
    window.setTimeout(() => {
      const activeEl = document.activeElement
      const stillWithinPopover = activeEl instanceof Node && (popoverRef.current?.contains(activeEl) || listCardRef.current?.contains(activeEl))
      focusWithinRef.current = Boolean(stillWithinPopover)
      if (!focusWithinRef.current) {
        scheduleHide()
      }
    }, 0)
  }

  const handleCopy = async (entry: PreparedUrlPopoverEntry) => {
    try {
      const value = entry.copyValueResolver ? await entry.copyValueResolver() : (entry.copyValue ?? entry.url)
      if (!value) return
      const copied = await copyTextToClipboard(value)
      if (!copied) return
      const key = entry.key
      setCopiedKey(key)
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = null
      }
      copiedTimerRef.current = setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current))
      }, 1200)
    } catch {
      return
    }
  }

  const handleCopyCredentialAction = async (entryKey: string, action: UrlPopoverCredentialAction) => {
    try {
      const copied = await action.onCopy()
      if (!copied) return
      const key = `${entryKey}:${action.key}`
      setCopiedCredentialKey(key)
      if (copiedCredentialTimerRef.current) {
        clearTimeout(copiedCredentialTimerRef.current)
        copiedCredentialTimerRef.current = null
      }
      copiedCredentialTimerRef.current = setTimeout(() => {
        setCopiedCredentialKey((current) => (current === key ? null : current))
      }, 1200)
    } catch {
      return
    }
  }

  const handleOpenEntry = async (entry: PreparedUrlPopoverEntry) => {
    if (openingEntryKey === entry.key) return
    setDetailCard(null)
    // 动作类条目（如快捷操作）点击即关闭，执行反馈交由调用方的 toast 承载。
    if (closeOnSelect) closePopover({ blur: true })
    const trackOpening = entry.kind === 'ssh'
    if (trackOpening) setOpeningEntryKey(entry.key)

    try {
      await openUrlPopoverItem(entry)
    } finally {
      if (trackOpening) {
        setOpeningEntryKey((current) => (current === entry.key ? null : current))
      }
    }
  }

  // 仅键盘导航时把激活项滚入视口；悬浮高亮不触发滚动
  const moveActiveEntry = (delta: number) => {
    if (filteredEntries.length === 0) return
    const startIndex = activeEntryIndex < 0 ? 0 : activeEntryIndex
    const nextIndex = (startIndex + delta + filteredEntries.length) % filteredEntries.length
    setActiveEntryIndex(nextIndex)
    window.requestAnimationFrame(() => {
      entryRefs.current[nextIndex]?.scrollIntoView({ block: 'nearest' })
    })
  }

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      if (copiedCredentialTimerRef.current) clearTimeout(copiedCredentialTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!show) {
      setQuery('')
      setCopiedKey(null)
      setCopiedCredentialKey(null)
      setOpeningEntryKey(null)
      setCredentialMenuOpen(false)
      setDetailCard(null)
      setSelectedCategory('all')
      setActiveEntryIndex(0)
      return
    }
    const rafId = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [show])

  useEffect(() => {
    if (!show) return
    if (filteredEntries.length === 0) {
      setActiveEntryIndex(-1)
    }
  }, [filteredEntries.length, show])

  useEffect(() => {
    if (!show) return

    const handlePointerDown = (event: globalThis.MouseEvent) => {
      if (isWithinInteractiveArea(event.target)) return
      closePopover({ blur: true })
    }

    window.addEventListener('mousedown', handlePointerDown)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
    }
  }, [show])

  if (!hasPopover) return <>{children}</>

  const popoverCardStyle = {
    zIndex,
    background: 'var(--color-popover)',
    border: '1px solid var(--color-border)',
    boxShadow: 'var(--shadow-popover)',
    backdropFilter: 'saturate(145%) blur(14px)',
    WebkitBackdropFilter: 'saturate(145%) blur(14px)',
  }

  const popoverCardHandlers = {
    onMouseEnter: handlePopoverEnter,
    onMouseLeave: handlePopoverLeave,
    onPointerDown: (event: ReactMouseEvent<HTMLDivElement>) => {
      event.stopPropagation()
    },
    onFocusCapture: handlePopoverFocusCapture,
    onBlurCapture: handlePopoverBlurCapture,
    onContextMenu: () => closePopover({ blur: true }),
    onClick: (event: ReactMouseEvent<HTMLDivElement>) => event.stopPropagation(),
  }

  const searchHeader = (
    <div className="relative z-[1] shrink-0 px-1.5 pb-2">
      <div className={showCategorySelect ? 'grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] items-center gap-1.5' : undefined}>
        <input
          ref={searchInputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActiveEntryIndex(0)
          }}
          onFocus={() => {
            focusWithinRef.current = true
            clearHideTimer()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              setQuery('')
              setActiveEntryIndex(0)
              return
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              moveActiveEntry(1)
              return
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              moveActiveEntry(-1)
              return
            }
            if (e.key === 'Enter' && filteredEntries[0]) {
              e.preventDefault()
              void handleOpenEntry(activeEntry ?? filteredEntries[0])
            }
          }}
          aria-activedescendant={activeEntry ? `url-popover-entry-${activeEntryIndexResolved}` : undefined}
          placeholder={searchPlaceholder ?? t('common.searchLinks')}
          className={`quiet-control h-8 rounded-full border-0 px-3 text-xs text-[color:var(--color-foreground)] placeholder:text-[color:var(--color-muted-foreground)]${showCategorySelect ? ' min-w-0 w-full' : ' w-full'}`}
        />
        {showCategorySelect && <UrlPopoverCategorySelect value={selectedCategory} options={categoryOptions} onChange={handleChangeCategory} floatingMenuRef={categoryMenuRef} onOpenChange={handleCategorySelectOpenChange} zIndex={zIndex + 1} />}
      </div>
    </div>
  )

  const linkList = (
    <div className="min-h-0 flex-1 overflow-y-auto px-1.5" style={{ overscrollBehavior: 'contain' }}>
      {filteredEntries.length === 0 ? (
        <div className="px-3 py-3 text-xs text-[color:var(--color-muted-foreground)]">{t('common.noMatches')}</div>
      ) : (
        groupedEntries.map(({ entry, index, isGroupStart, groupSize }) => {
          const isCopied = copiedKey === entry.key
          const isOpening = openingEntryKey === entry.key
          const isActive = index === activeEntryIndexResolved
          return (
            <Fragment key={entry.key}>
              {groupByLabel && isGroupStart && (
                <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
                  <Terminal className="h-3 w-3 shrink-0" />
                  <span className="min-w-0 truncate">{entry.label}</span>
                  {groupSize > 1 && <span className="shrink-0 tabular-nums opacity-70">{groupSize}</span>}
                </div>
              )}
              <div
                id={`url-popover-entry-${index}`}
                ref={(node) => {
                  entryRefs.current[index] = node
                }}
                className={`group/item flex items-center gap-1.5 py-2 pr-2.5 ${
                  groupByLabel ? 'ml-[13px] rounded-r-[14px] border-l border-[color:var(--color-border)] pl-2' : 'rounded-[14px] px-2.5'
                } ${isActive ? 'bg-[color:var(--color-accent)]/80' : 'hover:bg-[color:var(--color-accent)]/70'} ${isOpening ? 'cursor-progress' : 'cursor-pointer'}`}
                role="button"
                tabIndex={0}
                aria-busy={isOpening || undefined}
                aria-disabled={isOpening || undefined}
                aria-current={isActive || undefined}
                onClick={() => {
                  void handleOpenEntry(entry)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setDetailCard({ x: event.clientX, y: event.clientY, entry })
                }}
                onKeyDown={(e) => {
                  if (isOpening) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    void handleOpenEntry(entry)
                  }
                }}
                aria-label={entry.label}
                onMouseEnter={() => {
                  setActiveEntryIndex(index)
                }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left text-xs text-[color:var(--color-foreground)]/88 transition-colors hover:text-[color:var(--color-foreground)]">
                  {entry.kind === 'ssh' ? <Link2 className="h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]" /> : <ExternalLink className="h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]" />}
                  <div className="min-w-0 flex-1">
                    <span className="flex items-center gap-1">
                      <span className="truncate">{groupByLabel ? (entry.description ?? entry.url) : entry.label}</span>
                      {entry.source === 'shared' && <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('documentation.sharedBadge')}</span>}
                    </span>
                    {!groupByLabel && entry.description && <span className="block truncate text-[11px] text-[color:var(--color-muted-foreground)]">{entry.description}</span>}
                  </div>
                </div>
                {entry.credentialActions && entry.credentialActions.length > 0 && (
                  <UrlPopoverItemActionsMenu
                    entryKey={entry.key}
                    actions={entry.credentialActions}
                    copiedActionKey={copiedCredentialKey}
                    onCopyAction={(entryKey, action) => {
                      void handleCopyCredentialAction(entryKey, action)
                    }}
                    floatingMenuRef={itemActionsMenuRef}
                    onOpenChange={setCredentialMenuOpen}
                    zIndex={zIndex + 1}
                  />
                )}
                {isOpening ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[color:var(--color-accent)] px-2 py-0.5 text-[11px] text-[color:var(--color-foreground)]" aria-live="polite">
                    <RefreshCw className="h-3 w-3 animate-spin" />
                    {t('common.opening')}
                  </span>
                ) : (
                  <button
                    type="button"
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition-all duration-300 cursor-pointer active:scale-95 ${
                      isCopied ? 'scale-105 bg-[color:var(--color-success-background)] text-[color:var(--color-success)] opacity-100' : 'opacity-0 text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] group-hover/item:opacity-100'
                    }`}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleCopy(entry)
                    }}
                  >
                    {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {isCopied ? t('common.copied') : (entry.copyLabel ?? t('common.copy'))}
                  </button>
                )}
              </div>
            </Fragment>
          )
        })
      )}
    </div>
  )

  const popover =
    show &&
    (layout.split ? (
      <>
        <div ref={popoverRef} data-app-route-card-extension className="fixed flex flex-col rounded-[20px] px-1.5 py-2" style={{ ...popoverCardStyle, top: layout.top, left: layout.left, width: layout.width }} {...popoverCardHandlers}>
          {searchHeader}
        </div>
        <div ref={listCardRef} data-app-route-card-extension className="fixed flex flex-col rounded-[20px] px-1.5 py-2" style={{ ...popoverCardStyle, bottom: layout.listBottom, left: layout.left, maxHeight: layout.listMaxHeight, width: layout.width }} {...popoverCardHandlers}>
          {linkList}
        </div>
      </>
    ) : (
      <div ref={popoverRef} data-app-route-card-extension className="fixed flex flex-col rounded-[20px] px-1.5 py-2" style={{ ...popoverCardStyle, top: layout.top, left: layout.left, maxHeight: layout.maxHeight, width: layout.width }} {...popoverCardHandlers}>
        {searchHeader}
        {linkList}
      </div>
    ))

  return (
    <div
      ref={triggerRef}
      className={`relative inline-flex${triggerClassName ? ` ${triggerClassName}` : ''}`}
      onMouseEnter={handleTriggerEnter}
      onMouseLeave={handleTriggerLeave}
      onContextMenuCapture={(event) => {
        if (popoverRef.current?.contains(event.target as Node) || listCardRef.current?.contains(event.target as Node)) return
        closePopover({ blur: true })
      }}
    >
      {children}
      {createPortal(popover, document.body)}
      {detailCard &&
        createPortal(
          <UrlPopoverItemDetailCard
            cardRef={detailCardRef}
            position={{ x: detailCard.x, y: detailCard.y }}
            entry={detailCard.entry}
            zIndex={zIndex + 2}
            onClose={() => setDetailCard(null)}
            onOpenManager={
              onOpenManager &&
              (() => {
                setDetailCard(null)
                closePopover({ blur: true })
                onOpenManager()
              })
            }
          />,
          document.body,
        )}
    </div>
  )
}
