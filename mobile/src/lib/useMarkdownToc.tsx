import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { extractMarkdownHeadings, type FilePreviewMarkdownContext, type MarkdownHeadingItem } from 'workbench-file-preview'
import { ListIcon } from '../components/icons'
import { isEdgeSwipeBlockedBySystem, markEdgeSwipeBlockedBySystem } from './edgeSwipe'
import type { TocSide } from './markdownToc'

export type MarkdownToc = {
  /** 预览面板推上来的正文与滚动容器；面板卸载后为 null。 */
  context: FilePreviewMarkdownContext | null
  setContext: (context: FilePreviewMarkdownContext | null) => void
  headings: MarkdownHeadingItem[]
  /** 文档里最浅的标题层级，缩进以它为基准。 */
  minDepth: number
  /** 正文是否已全部加载。 */
  complete: boolean
  /** 当前展开的是哪一侧的抽屉；两边各一张卡，同时只展开一张。 */
  drawerSide: TocSide | null
  sheetOpen: boolean
  /** 边缘滑动当前是否可用：默认开启，实测被系统返回手势抢走过才停用。 */
  edgeSwipeEnabled: boolean
  openDrawer: (side: TocSide) => void
  closeDrawer: () => void
  openSheet: () => void
  closeSheet: () => void
  /** 边缘手势被系统返回抢走时调用，之后不再尝试边缘滑动。 */
  reportSystemClaimedGesture: () => void
  /** 直接塞给 `FilePreviewPanel` 的 `headerActions`。 */
  headerAction: ReactNode
}

/**
 * Markdown 目录的页面级状态：正文来自预览面板，目录 UI 全部留在手机端。
 *
 * 两条入口：边缘滑出侧边抽屉（默认开启）与头部按钮打开底部弹窗（任何时候都可用）。
 */
export function useMarkdownToc(): MarkdownToc {
  const [context, setContext] = useState<FilePreviewMarkdownContext | null>(null)
  const [drawerSide, setDrawerSide] = useState<TocSide | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [edgeSwipeBlocked, setEdgeSwipeBlocked] = useState(isEdgeSwipeBlockedBySystem)

  const headings = useMemo(() => {
    if (!context?.isMarkdown) return []
    // 行号偏移必须是 0：面板渲染标题时用的也是 0，两边不同源就跳不准。
    return extractMarkdownHeadings(context.text, 0)
  }, [context])

  const minDepth = useMemo(() => {
    const shallowest = headings.reduce((min, heading) => Math.min(min, heading.depth), Number.POSITIVE_INFINITY)
    return Number.isFinite(shallowest) ? shallowest : 1
  }, [headings])

  // 换文件、切源码、面板卸载：目录必须跟着收起，否则会挂在一份已经不存在的正文上。
  useEffect(() => {
    setDrawerSide(null)
    setSheetOpen(false)
  }, [context])

  const openDrawer = useCallback((side: TocSide) => setDrawerSide(side), [])
  const closeDrawer = useCallback(() => setDrawerSide(null), [])
  const openSheet = useCallback(() => setSheetOpen(true), [])
  const closeSheet = useCallback(() => setSheetOpen(false), [])
  const reportSystemClaimedGesture = useCallback(() => {
    markEdgeSwipeBlockedBySystem()
    setEdgeSwipeBlocked(true)
  }, [])

  // 目录按钮常驻：只要是 Markdown 就给入口，空目录点开显示「暂无标题」。
  const isMarkdown = context?.isMarkdown === true
  const headerAction = useMemo(
    () =>
      isMarkdown ? (
        <button type="button" className="fpv-icon-btn" aria-label="目录" onClick={openSheet}>
          <ListIcon size={17} />
        </button>
      ) : null,
    [isMarkdown, openSheet],
  )

  return {
    context,
    setContext,
    headings,
    minDepth,
    complete: context?.complete ?? true,
    drawerSide,
    sheetOpen,
    // 没有标题时不值得为一次空抽屉抢边缘手势；按钮入口仍在。
    edgeSwipeEnabled: headings.length > 0 && !edgeSwipeBlocked,
    openDrawer,
    closeDrawer,
    openSheet,
    closeSheet,
    reportSystemClaimedGesture,
    headerAction,
  }
}
