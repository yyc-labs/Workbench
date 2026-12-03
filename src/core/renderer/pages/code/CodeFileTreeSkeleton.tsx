const SKELETON_ROWS = [
  { depth: 0, width: '52%' },
  { depth: 1, width: '38%' },
  { depth: 1, width: '64%' },
  { depth: 2, width: '34%' },
  { depth: 2, width: '56%' },
  { depth: 1, width: '44%' },
  { depth: 0, width: '60%' },
  { depth: 1, width: '40%' },
  { depth: 1, width: '54%' },
  { depth: 2, width: '30%' },
  { depth: 0, width: '48%' },
  { depth: 1, width: '58%' },
] as const

type CodeFileTreeSkeletonProps = {
  /** 无障碍播报的加载文案；骨架视觉本身对读屏隐藏。 */
  label: string
  className?: string
}

/** 文件树加载骨架：模拟缩进层级与文件名长度，避免加载期出现空白或跳动。 */
export function CodeFileTreeSkeleton({ label, className }: CodeFileTreeSkeletonProps) {
  return (
    <div role="status" aria-label={label} className={className ? `code-tree-skeleton ${className}` : 'code-tree-skeleton'}>
      {SKELETON_ROWS.map((row) => (
        <div key={`${row.depth}-${row.width}`} className="code-tree-skeleton-row" style={{ paddingLeft: `${row.depth * 14}px` }}>
          <span className="git-panel-skeleton code-tree-skeleton-icon" />
          <span className="git-panel-skeleton code-tree-skeleton-bar" style={{ width: row.width }} />
        </div>
      ))}
    </div>
  )
}
