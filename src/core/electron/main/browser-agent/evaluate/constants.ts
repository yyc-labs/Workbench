/** 页面脚本执行预算与上限（单一来源）。 */
export const EVAL_SCRIPT_MAX_CHARS = 20_000
export const EVAL_DESCRIPTION_MAX_CHARS = 200
export const EVAL_RESULT_MAX_BYTES = 32_768
export const EVAL_PREVIEW_MAX_CHARS = 8_192
export const EVAL_DEFAULT_TIMEOUT_MS = 30_000
export const EVAL_MAX_TIMEOUT_MS = 120_000
export const EVAL_MIN_TIMEOUT_MS = 1_000
export const EVAL_PROBE_TIMEOUT_MS = 1_000
export const EVAL_GUARD_GRACE_MS = 1_000
/** 终止路径不能在渲染主线程阻塞时无限等待：attach / terminate 都必须有预算。 */
export const EVAL_SESSION_ATTACH_TIMEOUT_MS = 1_500
export const EVAL_TERMINATE_TIMEOUT_MS = 2_000
export const EVAL_QUEUE_MAX_DEPTH = 8
export const EVAL_DONE_POLL_MS = 500
