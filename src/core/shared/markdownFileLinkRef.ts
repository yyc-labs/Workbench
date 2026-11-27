/**
 * 「代码引用」链接契约的统一解析（纯函数，供三处共用）：
 * - 转录摄取 `shared/transcript/transcript.projectFiles.ts`（解包 `[label](target)`）
 * - md/转录渲染 `a` 组件 `renderer/pages/code/code.markdown.tsx`（点击跳转候选）
 * - 显示层内联引用 `renderer/lib/markdownProjectFileLink.ts`（存量纯文本救回）
 *
 * `[label](target)` 指向项目内文件，行号优先级：
 * 1. label 尾部 `:行号[:列]`
 * 2. target `#L行号` 片段
 * 3. target 路径尾部 `:行号[:列]`（外部工具常见写法）
 * 以后出现新的书写变体，只在这里扩展一条规则，各调用点自动共享同一解析结果。
 */

export type FileLinkLineRef = { line: number; column: number | null }

const LABEL_LINE_SUFFIX_PATTERN = /^(.+?)[:：](\d{1,7})(?:[:：](\d{1,7}))?$/
const PATH_LINE_SUFFIX_PATTERN = /[:：](\d{1,7})(?:[:：](\d{1,7}))?$/
const FRAGMENT_LINE_PATTERN = /#l?(\d{1,7})$/i
const TRANSCRIPT_REF_PREFIX = 'transcript-ref://'
const NESTED_TRANSCRIPT_REF_PATTERN = /transcript-ref:\/\/[^\s()[\]]+/
const LINK_SYNTAX_PATTERN = /[[\]()]/

function toLineRef(lineValue: string | undefined, columnValue: string | undefined): FileLinkLineRef | null {
  if (!lineValue) return null
  return { line: Number(lineValue), column: columnValue ? Number(columnValue) : null }
}

/** label 尾部 `:行号[:列]` → base + 行号；不匹配返回 null。 */
export function parseLabelLineSuffix(labelText: string): { base: string; line: number; column: number | null } | null {
  const match = LABEL_LINE_SUFFIX_PATTERN.exec(labelText.trim())
  if (!match) return null
  const ref = toLineRef(match[2], match[3])
  if (!ref) return null
  return { base: match[1], ...ref }
}

/** 剥离路径尾部的 `:行号[:列]`。 */
export function stripPathLineSuffix(path: string): { path: string; line: number | null; column: number | null } {
  const match = PATH_LINE_SUFFIX_PATTERN.exec(path)
  if (!match) return { path, line: null, column: null }
  const ref = toLineRef(match[1], match[2])
  return { path: path.slice(0, path.length - match[0].length), line: ref?.line ?? null, column: ref?.column ?? null }
}

/** 链接 target 拆成纯路径 + 行号（`?query`、`#L行号` 片段、路径尾 `:行号[:列]`）。 */
export function splitFileLinkTarget(target: string): { path: string; fragmentLine: number | null; line: number | null; column: number | null } {
  const trimmed = target.trim()
  const hashIndex = trimmed.indexOf('#')
  const fragment = hashIndex >= 0 ? trimmed.slice(hashIndex) : ''
  const fragmentMatch = FRAGMENT_LINE_PATTERN.exec(fragment)
  const stripped = stripPathLineSuffix(trimmed.split(/[?#]/, 1)[0] ?? '')
  return {
    path: stripped.path,
    fragmentLine: fragmentMatch ? Number(fragmentMatch[1]) : null,
    line: stripped.line,
    column: stripped.column,
  }
}

/** 行号优先级：label 尾部 `:行号[:列]` → target `#L行号` 片段 → target 路径尾 `:行号[:列]` → null。 */
export function parseFileLinkLineRef(labelText: string, href: string): { line: number | null; column: number | null } {
  const labelRef = parseLabelLineSuffix(labelText)
  if (labelRef) return { line: labelRef.line, column: labelRef.column }
  const target = splitFileLinkTarget(href)
  if (target.fragmentLine !== null) return { line: target.fragmentLine, column: null }
  if (target.line !== null) return { line: target.line, column: target.column }
  return { line: null, column: null }
}

/** 嵌套/坏链串救援：取其中第一个 transcript-ref:// href；没有返回 null。 */
export function extractTranscriptRefHref(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.startsWith(TRANSCRIPT_REF_PREFIX)) return trimmed
  const match = NESTED_TRANSCRIPT_REF_PATTERN.exec(trimmed)
  return match ? match[0] : null
}

/** 字符串仍含链接语法（方括号/圆括号）说明它是嵌套链接残留，不是真实文件路径。 */
export function containsLinkSyntax(value: string): boolean {
  return LINK_SYNTAX_PATTERN.test(value)
}
