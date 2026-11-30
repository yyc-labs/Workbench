import { createPortal } from 'react-dom'

/**
 * show-tooltip 的浮层：跟随命中点显示，不做成 SVG `<text>`，
 * 这样长文案可以自动换行、滚动时也能保持可读字号（SVG 里的字会随场景缩放）。
 */

export type SceneTooltipState = { text: string; x: number; y: number } | null

const TOOLTIP_MAX_WIDTH = 320
const TOOLTIP_EDGE_GAP = 12
/** 浮层默认贴在指针上方；上方空间不足时翻到下方。 */
const TOOLTIP_ABOVE_HEIGHT = 96

export function SceneTooltip({ tooltip }: { tooltip: SceneTooltipState }) {
  if (!tooltip) return null
  const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight
  const halfWidth = Math.min(TOOLTIP_MAX_WIDTH / 2, viewportWidth / 2 - TOOLTIP_EDGE_GAP)
  const left = Math.max(TOOLTIP_EDGE_GAP + halfWidth, Math.min(viewportWidth - TOOLTIP_EDGE_GAP - halfWidth, tooltip.x))
  const flipBelow = tooltip.y - TOOLTIP_ABOVE_HEIGHT < TOOLTIP_EDGE_GAP
  return createPortal(
    <div className="scene-tooltip" role="tooltip" style={{ left, top: tooltip.y, maxWidth: TOOLTIP_MAX_WIDTH, transform: flipBelow ? 'translate(-50%, 16px)' : 'translate(-50%, calc(-100% - 14px))' }}>
      {tooltip.text}
    </div>,
    document.body,
  )
}
