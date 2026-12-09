import type { PointerEvent as ReactPointerEvent } from 'react'

type AgentsSidebarSectionResizerProps = {
  isResizing: boolean
  /** 无障碍与悬浮说明文案（含双击恢复默认的提示）。 */
  label: string
  onStartResize: (event: ReactPointerEvent<HTMLElement>) => void
  onReset: () => void
}

/** 分隔线两侧各放宽的命中范围：线本身只有 1px，靠这条带子接住指针。 */
const HIT_SLOP_CLASS = '-left-2 -right-2 -top-2 -bottom-2'

/**
 * 「最近对话」与「项目」之间的横向分隔线：按住上下拖动改高度，双击回到默认高度。
 * 静止时是一条淡线，悬浮/拖拽时中间浮出一小段主色胶囊，提示这里可以拖。
 */
export function AgentsSidebarSectionResizer({ isResizing, label, onStartResize, onReset }: AgentsSidebarSectionResizerProps) {
  return (
    <div className="group relative h-px w-full shrink-0" role="separator" aria-orientation="horizontal" aria-label={label} title={label}>
      <div className={`absolute ${HIT_SLOP_CLASS} cursor-row-resize touch-none`} onPointerDown={onStartResize} onDoubleClick={onReset} />
      <div className={`pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[color:var(--color-border)] transition-opacity ${isResizing ? 'opacity-0' : 'opacity-70 group-hover:opacity-0'}`} />
      <div className={`pointer-events-none absolute left-1/2 top-1/2 h-[3px] w-9 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[color:var(--color-primary)]/45 transition-opacity ${isResizing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
    </div>
  )
}
