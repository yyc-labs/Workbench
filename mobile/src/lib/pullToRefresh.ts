/**
 * 下拉同步的手感参数与位移计算。
 *
 * 手机端最难受的场景是「以为同步过了，其实没同步」：从后台切回来、或者正好错过一次推送，
 * 页面上没有任何可以主动拉一把的地方。所以给滚动页加统一的「下拉同步」手势。
 *
 * 这个文件只放纯计算（阈值、阻尼、进度），手势与 DOM 在 `components/PullToRefresh.tsx`，
 * 拆开是为了这些数值能直接单测，不用模拟触摸事件。
 */

/** 手指位移超过这个值才认为想下拉；之内一律交给点击和正常滚动。 */
export const PULL_SLOP = 8

/** 触发同步所需的内容位移（不是手指位移）。 */
export const PULL_THRESHOLD = 56

/** 内容最多被拉下多少：再拖也不把页面拉穿，松手后回到阈值高度。 */
export const PULL_MAX = 92

/** 阈值之前 1:1 跟手，之后按阻尼走——越拉越沉，不会一下刷到底。 */
const PULL_FOLLOW = 22
const PULL_DAMPING = 0.42

/** 手指下拉位移 → 内容实际下移的距离（px）。往上拉（负值）恒为 0。 */
export function resolvePullDistance(dy: number): number {
  if (!Number.isFinite(dy) || dy <= 0) return 0
  if (dy <= PULL_FOLLOW) return dy
  const damped = PULL_FOLLOW + (dy - PULL_FOLLOW) * PULL_DAMPING
  // 留一位小数就够，避免每帧写一个又长又变的字符串进 CSS 变量。
  return Math.min(PULL_MAX, Math.round(damped * 10) / 10)
}

/** 松手时是否够格触发同步。 */
export function isPullTriggered(distance: number): boolean {
  return Number.isFinite(distance) && distance >= PULL_THRESHOLD
}

/** 0..1 的进度：只管指示条的透明度和箭头角度。 */
export function pullProgress(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0
  return Math.min(1, distance / PULL_THRESHOLD)
}

/** 滚到顶才能下拉：差一点点也算顶（部分 WebView 的 scrollTop 会留小数）。 */
export function isAtScrollTop(scrollTop: number): boolean {
  return !Number.isFinite(scrollTop) || scrollTop <= 0.5
}
