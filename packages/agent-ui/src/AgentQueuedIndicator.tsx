import { cn } from './cn'

type AgentQueuedIndicatorProps = {
  /** 该会话排队中的消息条数：0 或非法值不渲染任何东西。 */
  count: number
  /** 悬浮/无障碍说明：文案由调用方按自己的语言给，共享包不接管 i18n。 */
  title?: string
  /** 图标边长：会话行 12，输入卡上方面板头 13。 */
  size?: number
  /** 是否把条数写在图标后面（会话行空间紧时可以只留图标）。 */
  showCount?: boolean
  className?: string
}

/**
 * 「有排队消息」指示图标（方案 C · 层级叠片：三层叠片 + 队首实心点）。
 *
 * 语义是「本会话还有 N 条消息排在电脑端队列里」，所以只跟着它自己的会话出现：
 * 会话卡片元信息里挂一枚，展开后仍是这个会话的队列，而不是把项目里别处的排队一起点亮。
 *
 * 描边用 `currentColor`，深浅色主题由外层文字色决定；不依赖 `color-mix()`，
 * 老 WebView 缺样式时最多退化成同色描边，不会变成不可读的色块。徽标本身不做动效——
 * 列表里几十行一起呼吸只会变成噪音，运行状态另有状态指示器负责。
 */
export function AgentQueuedIndicator({ count, title, size = 12, showCount = false, className }: AgentQueuedIndicatorProps) {
  if (!Number.isFinite(count) || count <= 0) return null
  // 条数比图标本身再小一号：它是元信息里的注脚，不能把会话标题挤成配文。
  const countSize = Math.max(9, Math.round(size * 0.82))
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-0.5 leading-none', className)} title={title} aria-label={title}>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
        <path d="m12 4.4 7.4 3.7L12 11.8 4.6 8.1Z" opacity="0.55" />
        <path d="m4.6 12.1 7.4 3.7 7.4-3.7" opacity="0.42" />
        <path d="m4.6 16.1 7.4 3.7 7.4-3.7" opacity="0.26" />
        <circle cx="12" cy="8.1" r="1.9" fill="currentColor" stroke="none" />
      </svg>
      {showCount ? (
        <span className="tabular-nums" style={{ fontSize: countSize, lineHeight: 1 }}>
          {count}
        </span>
      ) : null}
    </span>
  )
}
