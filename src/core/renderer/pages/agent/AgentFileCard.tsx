import type { ReactNode } from 'react'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { parentDirectory } from '../code/code.helpers'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'

type AgentFileCardTone = 'review' | 'output'

const TONE_CLASSNAMES: Record<AgentFileCardTone, { active: string; idle: string }> = {
  review: {
    active: 'border-[color:var(--color-warning)]/45 bg-[color:var(--color-warning)]/16',
    idle: 'border-[color:var(--color-warning)]/22 bg-[color:var(--color-warning)]/10 hover:border-[color:var(--color-warning)]/38 hover:bg-[color:var(--color-warning)]/14',
  },
  output: {
    active: 'border-[color:var(--color-success)]/45 bg-[color:var(--color-success)]/16',
    idle: 'border-[color:var(--color-success)]/22 bg-[color:var(--color-success)]/10 hover:border-[color:var(--color-success)]/38 hover:bg-[color:var(--color-success)]/14',
  },
}

type AgentFileCardProps = {
  /** 项目相对路径：卡片主标题取文件名，副标题取目录，拖拽载荷也是它。 */
  path: string
  icon: ReactNode
  /** 右侧附加信息（行数统计、撤销标记等）。 */
  trailing?: ReactNode
  active?: boolean
  /** 所属 rail 的色系：白底右栏里用浅色调区分审阅（琥珀）与产出（薄荷绿）。 */
  tone: AgentFileCardTone
  onClick: () => void
  /** 项目外文件没有项目路径拖拽语义，传 false 关闭拖拽。 */
  draggable?: boolean
}

/** 审阅/产出共用的文件卡片：视觉对齐输入框里的文件附件卡（图标 + 文件名 + 目录）。 */
export function AgentFileCard({ path, icon, trailing, active = false, tone, onClick, draggable = true }: AgentFileCardProps) {
  const palette = TONE_CLASSNAMES[tone]
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={
        draggable
          ? (event) => {
              if (writeProjectPathsToDataTransfer(event.dataTransfer, [path]) === 0) event.preventDefault()
            }
          : undefined
      }
      onDragEnd={draggable ? endProjectPathDrag : undefined}
      onClick={onClick}
      title={path}
      className={`flex h-14 w-full min-w-0 items-center gap-2 rounded-[10px] border px-2.5 text-left transition-colors ${active ? palette.active : palette.idle}`}
    >
      {icon}
      <span className="block min-w-0 flex-1">
        <span className="block truncate text-[11.5px] leading-4 text-[color:var(--color-foreground)]">{fileNameFromRelativePath(path)}</span>
        <span className="block truncate font-mono text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{parentDirectory(path) ?? ''}</span>
      </span>
      {trailing ? <span className="flex shrink-0 items-center gap-1.5">{trailing}</span> : null}
    </button>
  )
}
