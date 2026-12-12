import { app } from 'electron'

/**
 * 构建时由 `electron.vite.config.ts` 的 define 注入，取不到 git 时 `__BUILD_COMMIT__` 为空串：
 * - `__BUILD_COMMIT__`：git short sha，工作区脏时形如 `5f17507-dirty`
 * - `__BUILD_AT__`：构建时间（本地时区，`2026-12-11 21:35`）
 * 测试里直接跑 TS 源码时两个都未定义（`typeof` 判空即可，不会 ReferenceError）。
 */
declare const __BUILD_COMMIT__: string
declare const __BUILD_AT__: string

let cached: string | undefined

/**
 * 构建标签：`<版本>+<sha>[-dirty] @<构建时间>`，回答「我现在跑的是哪一版」。
 *
 * 用户跑的是已安装包，`1.0.1` 这种版本号长期不变，光看版本分不出新旧构建；只带 sha 也不够——
 * 忘了提交时两次构建的 sha 完全一样，所以再带上 `-dirty` 和构建时间。
 * 浏览器工具的快照 header 直接报它，不用再靠错误字符串猜包里是旧代码还是新代码。
 */
export function appBuildLabel(): string {
  if (cached !== undefined) return cached
  let version = ''
  try {
    version = app.getVersion()
  } catch {
    version = ''
  }
  const commit = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : ''
  const at = typeof __BUILD_AT__ === 'string' ? __BUILD_AT__ : ''
  const base = `${version || '0.0.0-dev'}${commit ? `+${commit}` : ''}`
  cached = at ? `${base} @${at}` : base
  return cached
}
