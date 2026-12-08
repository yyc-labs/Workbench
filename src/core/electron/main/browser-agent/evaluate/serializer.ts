import { EVAL_RESULT_MAX_BYTES } from './constants'

/** 页面脚本只接受函数表达式：`() => …` / `async () => …`（宿主投递后调用一次）。 */
const FUNCTION_EXPRESSION = /^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/

export function isFunctionExpression(script: string): boolean {
  const trimmed = script.trim()
  if (!trimmed) return false
  if (FUNCTION_EXPRESSION.test(trimmed)) return true
  return /^(?:async\s+)?function\b/.test(trimmed)
}

/**
 * 页面侧完成序列化与预算：
 * - ≤32KB → { json }；
 * - 超限 → { truncated: true, originalBytes, preview }（合法 JSON 摘要）；
 * - 不可序列化 → { error: 'RESULT_NOT_SERIALIZABLE' }。
 * 宿主只收这段受限文本，避免大对象跨 CDP 传输。
 */
export function buildEvaluateExpression(script: string, timeoutMs: number): string {
  return `(async () => {
  const __state = (globalThis.__wbEvalState ??= { done: true, startedAt: 0 });
  const __encode = (value) => {
    const encoder = new TextEncoder();
    let json;
    try {
      json = JSON.stringify(value, function (_key, item) {
        if (typeof item === 'function') throw new Error('RESULT_NOT_SERIALIZABLE');
        if (typeof item === 'bigint') throw new Error('RESULT_NOT_SERIALIZABLE');
        if (item && typeof item === 'object' && typeof Node !== 'undefined' && item instanceof Node) throw new Error('RESULT_NOT_SERIALIZABLE');
        return item;
      });
    } catch {
      return { error: 'RESULT_NOT_SERIALIZABLE' };
    }
    if (json === undefined) return { error: 'RESULT_NOT_SERIALIZABLE' };
    const bytes = encoder.encode(json).length;
    if (bytes > ${EVAL_RESULT_MAX_BYTES}) return { truncated: true, originalBytes: bytes, preview: json.slice(0, ${8 * 1024}) };
    return { json };
  };
  let __fn;
  try {
    __fn = (${script});
  } catch (error) {
    return { error: 'SCRIPT_INVALID', message: String((error && error.message) || error) };
  }
  if (typeof __fn !== 'function') return { error: 'SCRIPT_INVALID', message: 'script must be a function expression' };
  __state.done = false;
  __state.startedAt = Date.now();
  const work = Promise.resolve()
    .then(async () => {
      try {
        return { value: await __fn() };
      } catch (error) {
        return { error: 'SCRIPT_ERROR', message: String((error && error.message) || error) };
      } finally {
        __state.done = true;
      }
    })
    .then((outcome) => ('error' in outcome ? outcome : __encode(outcome.value)));
  const guard = new Promise((resolve) => setTimeout(() => resolve({ __wbEvalTimeout: true }), ${timeoutMs}));
  return Promise.race([work, guard]);
})()`
}
