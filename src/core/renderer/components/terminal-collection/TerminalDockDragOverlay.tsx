import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { FloatingTerminalDock } from '../../../shared/types'
import { useI18n } from '../../i18n'

/**
 * 面板停靠拖拽预览层：只在拖拽期间挂载。
 *
 * 四边虚线命中区 + 命中方向的落点虚影（尺寸与最终面板一致 = sizeRatio），
 * 顶部提示 pill 延迟出现，避免快速拖动时一闪而过。
 */

const DOCK_ORDER: readonly FloatingTerminalDock[] = ['top', 'bottom', 'left', 'right']

const ZONE_GEOMETRY: Record<FloatingTerminalDock, CSSProperties> = {
  top: { top: 10, left: 10, right: 10, height: '18%' },
  bottom: { bottom: 10, left: 10, right: 10, height: '18%' },
  left: { top: 10, bottom: 10, left: 10, width: '16%' },
  right: { top: 10, bottom: 10, right: 10, width: '16%' },
}

const ZONE_LABEL_CLASS: Record<FloatingTerminalDock, string> = {
  top: 'left-3.5 top-2',
  bottom: 'left-3.5 bottom-2',
  left: 'left-2.5 top-2',
  right: 'right-2.5 bottom-2',
}

const ZONE_LABEL_KEY: Record<FloatingTerminalDock, string> = {
  top: 'terminalCollection.dockSideTop',
  bottom: 'terminalCollection.dockSideBottom',
  left: 'terminalCollection.dockSideLeft',
  right: 'terminalCollection.dockSideRight',
}

function ghostStyle(dock: FloatingTerminalDock, sizeRatio: number): CSSProperties {
  const ratioPercent = `${Math.round(sizeRatio * 100)}vh`
  const ratioPercentW = `${Math.round(sizeRatio * 100)}vw`
  switch (dock) {
    case 'bottom':
      return { left: 0, right: 0, bottom: 0, height: ratioPercent }
    case 'top':
      return { left: 0, right: 0, top: 0, height: ratioPercent }
    case 'left':
      return { top: 0, bottom: 0, left: 0, width: ratioPercentW }
    case 'right':
      return { top: 0, bottom: 0, right: 0, width: ratioPercentW }
  }
}

interface TerminalDockDragOverlayProps {
  visible: boolean
  zone: FloatingTerminalDock | null
  hintVisible: boolean
  sizeRatio: number
}

export function TerminalDockDragOverlay({ visible, zone, hintVisible, sizeRatio }: TerminalDockDragOverlayProps) {
  const { t } = useI18n()
  if (!visible) return null

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[9500]" aria-hidden="true">
      <div className="absolute inset-0 bg-[color:var(--color-primary)]/[0.03]" />
      {DOCK_ORDER.map((dock) => (
        <div key={dock} className={`absolute rounded-xl border-[1.5px] border-dashed transition-colors ${zone === dock ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/[0.12]' : 'border-[color:var(--color-primary)]/30 bg-[color:var(--color-primary)]/[0.04]'}`} style={ZONE_GEOMETRY[dock]}>
          <span className={`absolute text-[10.5px] font-semibold tracking-[0.2px] text-[color:var(--color-primary)] ${ZONE_LABEL_CLASS[dock]}`}>{t(ZONE_LABEL_KEY[dock])}</span>
        </div>
      ))}
      {zone ? <div className="absolute rounded-xl border-[1.5px] border-dashed border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/10" style={ghostStyle(zone, sizeRatio)} /> : null}
      {hintVisible ? (
        <div className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-full bg-[color:var(--color-foreground)]/90 px-3 py-1.5 text-[11px] text-[color:var(--color-background)] shadow-[var(--shadow-popover)]">
          <span>{zone ? t('terminalCollection.dockReleaseHint', { side: t(ZONE_LABEL_KEY[zone]) }) : t('terminalCollection.dockEdgeHint')}</span>
          <span className="rounded-[4px] border border-[color:var(--color-background)]/35 px-1 text-[9.5px] opacity-80">Esc</span>
        </div>
      ) : null}
    </div>,
    document.body,
  )
}
