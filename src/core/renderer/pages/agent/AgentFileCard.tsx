import type { ReactNode } from 'react'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'
import { parentDirectory } from '../code/code.helpers'

type AgentFileCardProps = {
  /** 项目相对路径：卡片主标题取文件名，副标题取目录，拖拽载荷也是它。 */
  path: string
  icon: ReactNode
  /** 右侧附加信息（行数统计、撤销标记等）。 */
  trailing?: ReactNode
  active?: boolean
  onClick: () => void
}

/** 审阅/产出共用的文件卡片：视觉对齐输入框里的文件附件卡（图标 + 文件名 + 目录）。 */
export function AgentFileCard({ path, icon, trailing, active = false, onClick }: AgentFileCardProps) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        if (writeProjectPathsToDataTransfer(event.dataTransfer, [path]) === 0) event.preventDefault()
      }}
      onDragEnd={endProjectPathDrag}
      onClick={onClick}
      title={path}
      className={`flex h-14 w-full min-w-0 items-center gap-2 rounded-[10px] border px-2.5 text-left transition-colors ${active ? 'border-[color:var(--color-primary)]/45 bg-[color:var(--color-accent)]/45' : 'border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/55 hover:border-[color:var(--color-primary)]/35 hover:bg-[color:var(--color-accent)]/35'}`}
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
