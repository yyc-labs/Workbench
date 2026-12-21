/**
 * 临时诊断日志（§1.5）：定位完成后必须删除本文件与所有调用点。
 * 日志 append 到 localStorage，CDP 可直接读；HMR 重载不丢。
 */
const KEY = 'workbench.tree.diag'
let seq = 0

export function treeDiag(event: string, data: Record<string, unknown> = {}): void {
  try {
    const entry = { seq: ++seq, t: Date.now(), event, ...data }
    const raw = window.localStorage.getItem(KEY) ?? '[]'
    const arr = JSON.parse(raw) as unknown[]
    arr.push(entry)
    window.localStorage.setItem(KEY, JSON.stringify(arr.slice(-800)))
  } catch {
    // 诊断不可写不影响功能
  }
}
