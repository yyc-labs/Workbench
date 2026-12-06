import { ClipboardCopy } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, resolveDropdownZIndex } from './dropdown'

export type TextSelectionContextMenuProps = {
  /** 右键位置（视口坐标）。 */
  x: number
  y: number
  onCopy: () => void
  onClose: () => void
}

const MENU_MIN_WIDTH = 132
const MENU_MAX_WIDTH = 260
const VIEWPORT_PADDING = 10
const POINTER_GAP = 4
/** 卡片还没测出真实尺寸前的估值：只影响第一帧的位置钳制。 */
const ESTIMATED_WIDTH = 168
const ESTIMATED_HEIGHT = 46

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min
  if (value > max) return max
  return value
}

/**
 * 选中页面文字后的右键卡片：目前只放「复制所选文字」这一条快捷动作。
 * 定位与关闭语义对齐 TextInputContextMenu（popover 质感、贴近窗口底部向上弹、Esc 与点外部关闭）；
 * 按钮用 onMouseDown 阻止默认，点下去不会先把选区清掉。
 * 优先级由宿主 TextSelectionContextMenuHost 在 window 捕获阶段保证，本组件只管展示。
 */
export function TextSelectionContextMenu({ x, y, onCopy, onClose }: TextSelectionContextMenuProps) {
  const { t } = useI18n()
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [menuSize, setMenuSize] = useState({ width: ESTIMATED_WIDTH, height: ESTIMATED_HEIGHT })

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!element) return
    const width = element.offsetWidth
    const height = element.offsetHeight
    if (width <= 0 || height <= 0) return
    setMenuSize((current) => (current.width === width && current.height === height ? current : { width, height }))
  })

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    const handleDismiss = () => onClose()
    // 打开卡片的 pointerdown 已经发生过，监听放到下一轮，避免刚开就被自己关掉。
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', handlePointerDown, true)
      document.addEventListener('keydown', handleKeyDown, true)
    }, 0)
    window.addEventListener('blur', handleDismiss)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', handleDismiss)
    }
  }, [onClose])

  const left = clamp(x, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, window.innerWidth - menuSize.width - VIEWPORT_PADDING))
  const spaceBelow = window.innerHeight - y - POINTER_GAP - VIEWPORT_PADDING
  const spaceAbove = y - POINTER_GAP - VIEWPORT_PADDING
  // 贴近窗口底部时向上弹，否则卡片会被裁掉一半。
  const opensUpward = spaceBelow < menuSize.height && spaceAbove > spaceBelow
  const preferredTop = opensUpward ? y - menuSize.height - POINTER_GAP : y + POINTER_GAP
  const top = clamp(preferredTop, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, window.innerHeight - menuSize.height - VIEWPORT_PADDING))

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('common.textContextMenu.selectionTitle')}
      data-text-selection-context-menu=""
      className={dropdownSurfaceClassName}
      style={{ ...dropdownSurfaceStyle, left, top, width: 'max-content', minWidth: MENU_MIN_WIDTH, maxWidth: MENU_MAX_WIDTH, zIndex: resolveDropdownZIndex() }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button type="button" role="menuitem" className="flex w-full items-center gap-2 whitespace-nowrap rounded-[10px] px-2.5 py-[7px] text-left text-[12px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onMouseDown={(event) => event.preventDefault()} onClick={onCopy}>
        <ClipboardCopy className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate">{t('common.textContextMenu.copySelection')}</span>
      </button>
    </div>,
    document.body,
  )
}
