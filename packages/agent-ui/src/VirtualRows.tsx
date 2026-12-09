import { useVirtualizer, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual'
import { type ReactNode, type RefObject, useCallback, useRef } from 'react'

/**
 * 动态高度虚拟滚动的公共封装。
 *
 * 长会话/长列表里真正吃资源的是「挂载 + 布局」而不是数据本身：一屏之外的行没必要存在。
 * 这里统一用 @tanstack/react-virtual：行高不写死，由 measureElement 实测，
 * 内容变化（流式正文变长、工具卡展开）时自动重测。
 */

/** 首屏估算行高：只影响首次滚动条长度，实测后会被纠正。 */
const DEFAULT_ESTIMATE_SIZE = 120

type UseVirtualRowsOptions<T> = {
  /** 滚动容器（必须是这个列表的外层可滚动元素）。 */
  scrollRef: RefObject<HTMLElement | null>
  items: readonly T[]
  /** 稳定的行 key（消息 id / 块 key）。缺省回落到 index。 */
  getItemKey?: (item: T, index: number) => string
  /** 行高估算：给不同行类型更贴近的首屏高度，减少首帧跳动。 */
  estimateSize?: (item: T, index: number) => number
  /** 视口外预挂载的行数。 */
  overscan?: number
  /** 行间距（px），与 CSS 里的视觉间距保持一致，避免用 margin 造成测量偏差。 */
  gap?: number
  /**
   * 行高变化时是否让虚拟器自己补偿 scrollTop（默认 true）。
   * 容器自己有一套跟随/锚定逻辑时关掉：否则折叠收起那几帧里，我们写“贴底”、它写“补偿”，
   * 两个写者抢同一个 scrollTop，折叠块下面的正文就会来回跳。
   */
  adjustScrollOnItemResize?: boolean
}

export type VirtualRowsState<T> = {
  virtualizer: Virtualizer<HTMLElement, Element>
  items: readonly T[]
  rows: VirtualItem[]
  totalSize: number
}

/** 关闭虚拟器的行高变化补偿：容器自己管滚动时用它，避免两个写者抢 scrollTop。 */
const NEVER_ADJUST_SCROLL = () => false

export function useVirtualRows<T>({ scrollRef, items, getItemKey, estimateSize, overscan = 6, gap = 0, adjustScrollOnItemResize = true }: UseVirtualRowsOptions<T>): VirtualRowsState<T> {
  // 回调与数据放进 ref 并在每次渲染前更新：传给虚拟器的函数保持稳定身份，
  // 否则每渲染都换引用会让它当“配置变了”重算一遍（会话流式输出时每帧都会发生）。
  const optionsRef = useRef({ items, getItemKey, estimateSize })
  optionsRef.current = { items, getItemKey, estimateSize }

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const stableEstimateSize = useCallback((index: number) => {
    const current = optionsRef.current
    const item = current.items[index]
    return item === undefined ? DEFAULT_ESTIMATE_SIZE : (current.estimateSize?.(item, index) ?? DEFAULT_ESTIMATE_SIZE)
  }, [])
  const stableGetItemKey = useCallback((index: number) => {
    const current = optionsRef.current
    const item = current.items[index]
    if (item === undefined) return index
    return current.getItemKey?.(item, index) ?? index
  }, [])

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement,
    estimateSize: stableEstimateSize,
    getItemKey: stableGetItemKey,
    overscan,
    gap,
    ...(adjustScrollOnItemResize ? {} : { shouldAdjustScrollPositionOnItemSizeChange: NEVER_ADJUST_SCROLL }),
  })

  return { virtualizer, items, rows: virtualizer.getVirtualItems(), totalSize: virtualizer.getTotalSize() }
}

type VirtualRowsProps<T> = {
  state: VirtualRowsState<T>
  renderItem: (item: T, index: number) => ReactNode
  className?: string
}

/**
 * 虚拟行渲染：内层高度 = 总高度（滚动条长度正确），每行绝对定位 + translateY。
 * 必须配合 measureElement，否则动态内容会错位。
 */
export function VirtualRows<T>({ state, renderItem, className }: VirtualRowsProps<T>) {
  const { virtualizer, items, rows, totalSize } = state
  return (
    <div className={className} style={{ height: totalSize, position: 'relative', width: '100%' }}>
      {rows.map((row) => {
        const item = items[row.index]
        if (item === undefined) return null
        return (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${row.start}px)`,
            }}
          >
            {renderItem(item, row.index)}
          </div>
        )
      })}
    </div>
  )
}
