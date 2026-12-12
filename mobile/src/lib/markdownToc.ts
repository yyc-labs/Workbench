/**
 * Markdown 目录卡片的手感参数与判定。
 *
 * 这个文件只放纯计算（阈值、跟手进度、吸附、当前章节定位），手势与 DOM 在
 * `components/MarkdownTocLayer.tsx`，拆开是为了这些数值能直接单测，不用模拟触摸事件。
 */

/** 手指横向位移超过这个值才考虑接管；之内一律交给点击和正常滚动。 */
export const TOC_SLOP = 10

/** 横向位移至少是纵向的几倍才算「拉目录」而不是滚动正文。 */
export const TOC_CLAIM_RATIO = 1.5

/** 松手时展开所需的比例（没有达到甩动速度时）。 */
export const TOC_OPEN_RATIO = 0.5

/** 往外拖到多窄算关闭：比展开阈值宽松，免得手一抖就把目录关掉。 */
export const TOC_CLOSE_RATIO = 0.75

/** 甩动速度阈值（px/ms）：超过它就按方向决定，不看拖到哪了。 */
export const TOC_FLICK_VELOCITY = 0.5

/** 算速度只看最近这段时间的样本。 */
export const TOC_VELOCITY_WINDOW_MS = 100

/** 目录最多缩进几级：再深就把文字挤没了。 */
export const TOC_MAX_INDENT_LEVEL = 2

/** 目录最多列多少个标题。 */
export const TOC_MAX_ITEMS = 200

/** 边缘触发区宽度：随屏幕宽窄浮动，窄屏不至于太难点到，宽屏不至于误触。 */
export function tocEdgeWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 18
  return Math.min(28, Math.max(18, Math.round(viewportWidth * 0.06)))
}

/** 抽屉宽度：够宽才看得全标题，又不能把正文全挡住。 */
export function tocDrawerWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 320
  return Math.round(Math.min(viewportWidth * 0.78, 420))
}

export type TocSide = 'left' | 'right'

/** 起点落在哪条边缘的触发区里；两条边缘都支持，卡片从手指所在一侧滑出。 */
export function resolveTocSide(x: number, viewportWidth: number): TocSide | null {
  if (!Number.isFinite(x) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) return null
  const edge = tocEdgeWidth(viewportWidth)
  if (x <= edge) return 'left'
  if (x >= viewportWidth - edge) return 'right'
  return null
}

/** 朝内拖得够多、且明显是横向手势，才接管。 */
export function shouldClaimTocGesture(inward: number, dy: number): boolean {
  if (!Number.isFinite(inward) || !Number.isFinite(dy)) return false
  if (inward < TOC_SLOP) return false
  return Math.abs(inward) >= TOC_CLAIM_RATIO * Math.abs(dy)
}

/** 纵向分量占优：这是滚动正文，直接放弃这次手势。 */
export function isVerticalTocGesture(inward: number, dy: number): boolean {
  if (!Number.isFinite(inward) || !Number.isFinite(dy)) return false
  return Math.abs(dy) >= TOC_SLOP && Math.abs(dy) > Math.abs(inward)
}

/** 0..1 的展开进度：拖满一个抽屉宽度就是 100%。 */
export function tocDragProgress(inward: number, drawerWidth: number): number {
  if (!Number.isFinite(inward) || !Number.isFinite(drawerWidth) || drawerWidth <= 0) return 0
  return Math.min(1, Math.max(0, inward / drawerWidth))
}

export type TocDragSample = { time: number; inward: number }

/** 最近 100ms 的平均速度（px/ms，朝展开方向为正）。样本不够或没动过返回 0。 */
export function resolveTocVelocity(samples: readonly TocDragSample[]): number {
  if (samples.length < 2) return 0
  const latest = samples[samples.length - 1]
  let first = latest
  for (let index = samples.length - 2; index >= 0; index -= 1) {
    if (latest.time - samples[index].time > TOC_VELOCITY_WINDOW_MS) break
    first = samples[index]
  }
  const elapsed = latest.time - first.time
  if (elapsed <= 0) return 0
  return (latest.inward - first.inward) / elapsed
}

/** 从边缘滑出后松手：是否展开。 */
export function shouldSettleOpen(progress: number, velocity: number): boolean {
  if (!Number.isFinite(progress)) return false
  if (Number.isFinite(velocity) && Math.abs(velocity) >= TOC_FLICK_VELOCITY) return velocity > 0
  return progress >= TOC_OPEN_RATIO
}

/** 在抽屉里往外拖后松手：是否关闭。 */
export function shouldSettleClosed(progress: number, velocity: number): boolean {
  if (!Number.isFinite(progress)) return false
  if (Number.isFinite(velocity) && Math.abs(velocity) >= TOC_FLICK_VELOCITY) return velocity < 0
  return progress <= TOC_CLOSE_RATIO
}

/** 相对缩进层级：以文档里最浅的标题为 0，最深压到 `TOC_MAX_INDENT_LEVEL`。 */
export function tocIndentLevel(depth: number, minDepth: number): number {
  if (!Number.isFinite(depth) || !Number.isFinite(minDepth)) return 0
  return Math.min(TOC_MAX_INDENT_LEVEL, Math.max(0, depth - minDepth))
}

/** 当前读到第几节：最后一个起始行不晚于当前行的标题；一个都没有返回 -1。 */
export function findActiveHeadingIndex(headings: readonly { lineNumber: number }[], line: number): number {
  if (!Number.isFinite(line) || headings.length === 0) return -1
  let low = 0
  let high = headings.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (headings[middle].lineNumber <= line) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}
