import { ClipboardCopy, ClipboardPaste, ScanText, Scissors } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, resolveDropdownZIndex } from './dropdown'

export type TextInputContextMenuProps = {
  /** 右键位置（视口坐标）。 */
  x: number
  y: number
  canCut: boolean
  canCopy: boolean
  canPaste: boolean
  onCut: () => void
  onCopy: () => void
  onPaste: () => void
  onSelectAll: () => void
  onClose: () => void
}

const MENU_MIN_WIDTH = 120
const MENU_MAX_WIDTH = 240
const VIEWPORT_PADDING = 10
const POINTER_GAP = 4
/** 卡片还没测出真实尺寸前的估值：只影响第一帧的位置钳制。 */
const ESTIMATED_WIDTH = 150
const ESTIMATED_HEIGHT = 172

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min
  if (value > max) return max
  return value
}

/**
 * 所有输入框共用的右键卡片：剪切 / 复制 / 粘贴 / 全选。
 * 定位与关闭行为对齐项目里其它弹层（popover 质感、Esc 关闭、点外部关闭），
 * 按钮一律 onMouseDown 阻止默认，保证点击时输入框不丢焦点、不丢选区。
 */
export function TextInputContextMenu({ x, y, canCut, canCopy, canPaste, onCut, onCopy, onPaste, onSelectAll, onClose }: TextInputContextMenuProps) {
  const { t } = useI18n()
  const menuRef = useRef<HTMLDivElement | null>(null)
  // 宽度交给内容决定（中文只有两三个字，固定宽度会留大片空白），只夹一个上下限。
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
    // 打开卡片的 pointerdown 早就发生过，监听放到下一轮，避免刚开就被自己关掉。
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', handlePointerDown, true)
      document.addEventListener('keydown', handleKeyDown, true)
    }, 0)
    // 不监听 scroll/resize：流式输出会持续滚动、重排，卡片该跟着输入框重定位（由宿主负责），
    // 而不是被无关的布局变化关掉。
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

  const iconClassName = 'h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]'
  const items = [
    { key: 'cut', label: t('common.textContextMenu.cut'), icon: <Scissors className={iconClassName} strokeWidth={1.8} />, disabled: !canCut, action: onCut },
    { key: 'copy', label: t('common.textContextMenu.copy'), icon: <ClipboardCopy className={iconClassName} strokeWidth={1.8} />, disabled: !canCopy, action: onCopy },
    { key: 'paste', label: t('common.textContextMenu.paste'), icon: <ClipboardPaste className={iconClassName} strokeWidth={1.8} />, disabled: !canPaste, action: onPaste },
  ]

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('common.textContextMenu.title')}
      data-text-input-context-menu=""
      className={dropdownSurfaceClassName}
      style={{ ...dropdownSurfaceStyle, left, top, width: 'max-content', minWidth: MENU_MIN_WIDTH, maxWidth: MENU_MAX_WIDTH, zIndex: resolveDropdownZIndex() }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          className={['flex w-full items-center gap-2 whitespace-nowrap rounded-[10px] px-2.5 py-[7px] text-left text-[12px] text-[color:var(--color-foreground)] transition-colors', item.disabled ? 'cursor-not-allowed opacity-45' : 'hover:bg-[color:var(--color-accent)]'].join(' ')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={item.action}
        >
          {item.icon}
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </button>
      ))}
      <div className="mx-2 my-1 h-px bg-[color:var(--color-border)]/60" />
      <button type="button" role="menuitem" className="flex w-full items-center gap-2 whitespace-nowrap rounded-[10px] px-2.5 py-[7px] text-left text-[12px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onMouseDown={(event) => event.preventDefault()} onClick={onSelectAll}>
        <ScanText className={iconClassName} strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate">{t('common.textContextMenu.selectAll')}</span>
      </button>
    </div>,
    document.body,
  )
}
