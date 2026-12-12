import type { ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'

type ModalShellProps = {
  open: boolean
  onClose: () => void
  children: ReactNode
  widthClassName?: string
  baseZIndex?: number
  ariaLabel?: string
  overlayClassName?: string
  panelClassName?: string
  /** 进行中的弹窗（正在拉起 agent 等）关掉它等于把结果丢在半路：置 false 屏蔽 Esc 与点遮罩，只留显式按钮出口。 */
  dismissible?: boolean
  /** 无卡片外框的全屏模式：面板铺满视口、去掉背景/描边/圆角/内边距，遮罩与点空白关闭由调用方自己处理。 */
  plain?: boolean
}

const MODAL_SHELL_BASE_Z_INDEX = 10040

const modalStack: number[] = []
let nextModalId = 1
/** 打开中的弹窗层级栈：弹窗内的浮层（下拉等）必须高于最上层面板才点得到。 */
const modalLayers: { id: number; baseZIndex: number }[] = []

/** 最上层弹窗的面板 z-index；没有弹窗时返回 null（浮层用默认下拉层级）。 */
export function getModalPanelZIndex(): number | null {
  const top = modalLayers[modalLayers.length - 1]
  return top ? top.baseZIndex + 1 : null
}

function ModalShell({ open, onClose, children, widthClassName = 'max-w-[760px]', baseZIndex = MODAL_SHELL_BASE_Z_INDEX, ariaLabel, overlayClassName = '', panelClassName = '', dismissible = true, plain = false }: ModalShellProps) {
  const { t } = useI18n()
  const modalIdRef = useRef<number>(0)
  // 用 ref 读，避免 dismissible 翻转时重跑注册 effect（那会把弹窗从 Esc 栈里弹出再压回，改变嵌套弹窗的关闭顺序）。
  const dismissibleRef = useRef(dismissible)

  useEffect(() => {
    dismissibleRef.current = dismissible
  }, [dismissible])

  if (modalIdRef.current === 0) {
    modalIdRef.current = nextModalId
    nextModalId += 1
  }

  useEffect(() => {
    if (!open) return

    const modalId = modalIdRef.current
    modalStack.push(modalId)
    modalLayers.push({ id: modalId, baseZIndex })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (modalStack[modalStack.length - 1] !== modalId) return
      if (!dismissibleRef.current) return
      event.preventDefault()
      onClose()
    }

    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      const index = modalStack.lastIndexOf(modalId)
      if (index >= 0) {
        modalStack.splice(index, 1)
      }
      const layerIndex = modalLayers.map((layer) => layer.id).lastIndexOf(modalId)
      if (layerIndex >= 0) {
        modalLayers.splice(layerIndex, 1)
      }
    }
  }, [baseZIndex, onClose, open])

  if (!open) return null

  return createPortal(
    // Portal 合成事件沿 React 树冒泡：不在容器上截断 contextmenu，弹窗内
    // 右键会冒回宿主卡片/页面的右键处理器（如 ProjectCard 的卡片菜单）。
    // 只 stopPropagation 不 preventDefault，保留默认行为与全局手势 capture。
    <div className={plain ? 'fixed inset-0' : 'fixed inset-0 flex items-center justify-center p-4'} style={{ zIndex: baseZIndex }} onContextMenu={(event) => event.stopPropagation()} onPointerDown={plain ? (event) => event.stopPropagation() : undefined}>
      {plain ? null : (
        <button
          type="button"
          className={`modal-overlay-backdrop absolute inset-0 bg-black/25 backdrop-blur-[1px] ${overlayClassName}`.trim()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            if (!dismissible) return
            onClose()
          }}
          aria-label={t('common.closeDialog')}
        />
      )}
      <div
        className={plain ? `relative h-full w-full ${panelClassName}`.trim() : `relative w-full ${widthClassName} rounded-[20px] border p-5 ${panelClassName}`.trim()}
        style={
          plain
            ? { zIndex: baseZIndex + 1 }
            : {
                zIndex: baseZIndex + 1,
                background: 'var(--color-popover)',
                borderColor: 'var(--color-border)',
                boxShadow: 'var(--shadow-popover)',
              }
        }
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
      >
        {children}
      </div>
    </div>,
    document.body,
  )
}

export { ModalShell }
