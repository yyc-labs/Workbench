/**
 * 路径归属判断纯函数（docs/todo/22 §12.5 下沉 shared）：
 * realpath 之后的目标必须落在声明的根目录内。分隔符不敏感、支持 win32/posix 两种风格。
 */

function normalizeSeparators(value: string): string {
  return value.replace(/\\/g, '/')
}

function stripTrailingSlash(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, '') : value
}

/** targetRealPath 必须等于 rootRealPath 或位于其内，否则返回 false（调用方决定拒绝姿势）。 */
export function isWithinRoot(rootRealPath: string, targetRealPath: string): boolean {
  const root = stripTrailingSlash(normalizeSeparators(rootRealPath))
  const target = stripTrailingSlash(normalizeSeparators(targetRealPath))
  if (!root || !target) return false
  return target === root || target.startsWith(`${root}/`)
}

/** 目标是否在根目录之外（symlink 逃逸检测的常用谓词）。 */
export function escapesRoot(rootRealPath: string, targetRealPath: string): boolean {
  return !isWithinRoot(rootRealPath, targetRealPath)
}
