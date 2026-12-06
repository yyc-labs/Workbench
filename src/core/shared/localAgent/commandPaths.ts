/**
 * 删除类命令的「目标危险性」判定（纯逻辑，主/worker/renderer/测试共用）。
 *
 * 判断一个目标参数是不是「删了不是丢文件，而是丢系统」：根目录、盘符根、家目录、
 * 当前/父目录、通配到整目录，以及 POSIX / Windows 的系统目录本体（子目录不算）。
 *
 * 两处消费同一个判定，避免口径分叉：
 * - `commandPolicy` 用它把删除类命令从 dangerous 升到 critical（硬拒，见 `classifyAgentCommand`）；
 * - `commandRules` 用它拒绝为这类目标生成免问规则（放行一次就是不可逆事故）。
 */

/** 整条命令只有这类目标时，等价于删根/删盘/删家目录/删当前目录。 */
const UNSAFE_TARGET_PATTERNS: readonly RegExp[] = [
  /^[\\/]+$/, // `/`、`\`、`//`
  /^[A-Za-z]:[\\/]*$/, // `C:`、`C:\`、`C:/`
  /^~[\\/]?$/, // `~`、`~/`、`~\`
  /^\.\.?[\\/]?$/, // `.`、`..`、`./`、`../`
  /^\*$/, // `*`
  /^\*\.\*$/, // `*.*`
]

/** 目录下「全部内容」的写法：`/tmp/*`、`tmps/*.*`。回到目录本身再判一次。 */
const WILDCARD_CHILD = /^(.*)[\\/]\*(\.[*A-Za-z0-9]*)?$/

/** POSIX 系统目录本体：精确命中才升级（`/home/me/proj` 这类子目录照常按 dangerous 审批）。 */
const POSIX_SYSTEM_DIRS = new Set(['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/dev', '/proc', '/sys', '/var', '/opt', '/root', '/home', '/srv', '/run'])

/** Windows 系统目录本体（归一化为 `c:/windows` 后再比对）。 */
const WINDOWS_SYSTEM_DIRS = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'users'])

/**
 * 该目标参数是否属于「不能交给自动执行/不能记忆」的删除目标。
 * 空目标也算（`rm -rf` 少写参数时不该被当成安全）。
 */
export function isUnsafeDeleteTarget(target: string): boolean {
  const clean = target.trim().replace(/^["']|["']$/g, '')
  if (!clean) return true
  if (UNSAFE_TARGET_PATTERNS.some((pattern) => pattern.test(clean))) return true
  // `dir/*` 等价于删掉 dir 的全部内容：先回到 dir 本身再判（`/*` 会回到空串 → 判为危险）。
  const wildcard = WILDCARD_CHILD.exec(clean)
  if (wildcard) return isUnsafeDeleteTarget(wildcard[1])
  const normalized = clean.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  if (POSIX_SYSTEM_DIRS.has(normalized)) return true
  const windows = /^[A-Za-z]:\/(.+)$/.exec(normalized)
  return windows ? WINDOWS_SYSTEM_DIRS.has(windows[1].toLowerCase()) : false
}
