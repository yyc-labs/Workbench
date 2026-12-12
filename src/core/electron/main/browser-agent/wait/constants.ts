/** 等待引擎常量（单一来源）：超时、窗口、预算与上限。 */

export const WAIT_DEFAULT_TIMEOUT_MS = 30_000
export const WAIT_MAX_TIMEOUT_MS = 120_000
export const WAIT_MIN_TIMEOUT_MS = 1_000
export const WAIT_MAX_CONDITIONS = 8
export const WAIT_TICK_MS = 200
export const TEXT_STABLE_DEFAULT_MS = 1_200
export const QUIET_DEFAULT_MS = 800
export const START_ACTIVITY_DEFAULT_MS = 20_000
export const START_ACTIVITY_MIN_MS = 1_000
export const START_ACTIVITY_MAX_MS = 120_000
export const RESPONSE_LOOKBACK_DEFAULT_MS = 2_000
export const RESPONSE_LOOKBACK_MAX_MS = 10_000
export const STREAM_GRACE_MS = 1_500
export const WAIT_TAIL_CHARS = 400
export const BASELINE_TTL_MS = 60_000
export const ACTION_MARKER_TTL_MS = 120_000
export const ACTION_MARKER_MAX_PER_TAB = 20
export const WAIT_VALUE_MIN_MS = 100
export const WAIT_VALUE_MAX_MS = 10_000
export const GLOB_MAX_CHARS = 500
/**
 * 在途请求多久完全没有响应就算「异常长连接」并排除。
 * 有些站点的埋点/长轮询永远不返回响应，pendingCount 会一直非 0，
 * networkQuiet / networkidle 就永远无法满足（实测审核表页 20s+ 仍 pending 3 个）。
 */
export const NO_RESPONSE_GRACE_MS = 15_000
