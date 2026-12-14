/**
 * Host 路径安全（docs/reference/agent-runtime-architecture.md §8.2）。
 *
 * 规则：规范化 → realpath（解析符号链接 / Windows Junction）→ 对 cwd + additionalDirectories
 * 做 containment；Windows 大小写不敏感比较；`..`、UNC、`\\?\` 前缀单独处理。
 * 写目标不存在时校验真实父目录，避免用「路径字符串检查 + 之后重新打开」的 TOCTOU 漏洞。
 */
export interface PathResolution {
  ok: boolean
  path?: string
  reason?: 'outside' | 'invalid'
}

export interface ResolveContainedPathInput {
  candidate: string
  roots: readonly string[]
  realpath: (path: string) => Promise<string>
  caseInsensitive?: boolean
  /** 写目标可以不存在：校验真实父目录 */
  allowMissing?: boolean
}

const WINDOWS_LONG_PREFIX = /^\\\\\?\\/

/** 规范化为比较用路径：/ 分隔、去掉 . 与 ..、保留盘符/UNC，去掉结尾斜杠。 */
export function canonicalPath(input: string): string {
  let value = String(input ?? '').trim()
  if (!value) return ''
  if (value.includes('\u0000')) throw new Error('Path contains NUL byte')
  value = value.replace(WINDOWS_LONG_PREFIX, '').replace(/\\/g, '/')
  const unc = value.startsWith('//')
  const drive = /^([A-Za-z]):\/?/.exec(value)
  let prefix = ''
  let rest = value
  if (drive) {
    prefix = `${drive[1].toUpperCase()}:/`
    rest = value.slice(drive[0].length)
  } else if (unc) {
    prefix = '//'
    rest = value.slice(2)
  } else if (value.startsWith('/')) {
    prefix = '/'
    rest = value.slice(1)
  }
  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (segments.length && segments[segments.length - 1] !== '..') segments.pop()
      else if (!prefix) segments.push('..')
      continue
    }
    segments.push(segment)
  }
  if (!prefix && !segments.length) return '.'
  const joined = `${prefix}${segments.join('/')}`
  return joined === 'C:/' ? joined : joined.replace(/\/+$/, '') || '/'
}

export function isAbsolutePath(value: string): boolean {
  return /^([A-Za-z]:|\/|\\\\|\/\/)/.test(value)
}

function comparable(value: string, caseInsensitive: boolean): string {
  return caseInsensitive ? value.toLowerCase() : value
}

/** 纯字符串 containment：不访问文件系统。 */
export function isLexicallyContained(root: string, target: string, caseInsensitive = false): boolean {
  const normalizedRoot = canonicalPath(root)
  const normalizedTarget = canonicalPath(target)
  if (!normalizedRoot || !normalizedTarget) return false
  const rootCmp = comparable(normalizedRoot, caseInsensitive)
  const targetCmp = comparable(normalizedTarget, caseInsensitive)
  if (rootCmp === targetCmp) return true
  const separator = rootCmp.endsWith('/') ? '' : '/'
  return targetCmp.startsWith(`${rootCmp}${separator}`)
}

function dirnameOf(value: string): string {
  const canonical = canonicalPath(value)
  const index = canonical.lastIndexOf('/')
  if (index < 0) return canonical
  if (index === 0) return '/'
  if (index === 2 && /^[A-Za-z]:/.test(canonical)) return `${canonical.slice(0, 2)}/`
  return canonical.slice(0, index)
}

function joinPath(parent: string, name: string): string {
  const canonical = canonicalPath(parent)
  return canonical.endsWith('/') ? `${canonical}${name}` : `${canonical}/${name}`
}

/** 解析目标并验证落在任一允许根内；真实路径通过 realpath 得到。 */
export async function resolveContainedPath(input: ResolveContainedPathInput): Promise<PathResolution> {
  const candidate = String(input.candidate ?? '').trim()
  if (!candidate || !isAbsolutePath(candidate)) return { ok: false, reason: 'invalid' }
  const caseInsensitive = input.caseInsensitive ?? /^[A-Za-z]:|^\/\//.test(candidate.replace(/\\/g, '/'))
  let realRoots: string[] = []
  for (const root of input.roots) {
    try {
      realRoots.push(await input.realpath(root))
    } catch {
      /* 不存在的根不能作为允许范围 */
    }
  }
  if (!realRoots.length) return { ok: false, reason: 'outside' }

  let realTarget: string
  try {
    realTarget = await input.realpath(candidate)
  } catch {
    if (!input.allowMissing) return { ok: false, reason: 'invalid' }
    const parent = dirnameOf(candidate)
    try {
      const realParent = await input.realpath(parent)
      realTarget = joinPath(realParent, canonicalPath(candidate).slice(parent.length).replace(/^\//, ''))
    } catch {
      return { ok: false, reason: 'invalid' }
    }
  }
  const contained = realRoots.some((root) => isLexicallyContained(root, realTarget, caseInsensitive))
  return contained ? { ok: true, path: realTarget } : { ok: false, reason: 'outside' }
}
