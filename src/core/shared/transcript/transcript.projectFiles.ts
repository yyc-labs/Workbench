import { RUN_TASK_CONFIG_DIR_NAME } from '../runTasks'

/**
 * Project-file transcript convention: external tools drop plain Markdown
 * documents under `<project>/.yworkbench/transcripts/<slug>.md`. The files are
 * valid CommonMark (embedded `<svg>`, standard `[path:line](path)` links), and
 * this module turns them into transcript sessions: frontmatter scalars for
 * metadata, and standard links that point at project files are unwrapped to
 * plain `path:line` text so the existing reference collector can re-link them
 * as app-native `transcript-ref://` anchors without producing nested links.
 */

export const TRANSCRIPT_PROJECT_DIR_NAME = 'transcripts'
export const PROJECT_FILE_SESSION_ID_PREFIX = 'ts-file-'
/** Onboarding doc auto-written into every transcript directory; never ingested as a transcript. */
export const TRANSCRIPT_DIR_README_NAME = 'README.md'

/** Absolute path of the per-project transcript directory (POSIX-style join). */
export function projectTranscriptsDirPath(projectPath: string): string {
  return `${projectPath.replace(/[\\/]+$/, '')}/${RUN_TASK_CONFIG_DIR_NAME}/${TRANSCRIPT_PROJECT_DIR_NAME}`
}

/** Directory file names accepted as transcript documents: `<slug>.md`. */
export function transcriptSlugFromFileName(fileName: string): string | null {
  if (fileName.trim().toLowerCase() === TRANSCRIPT_DIR_README_NAME.toLowerCase()) return null
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]{0,79})\.md$/i.exec(fileName.trim())
  if (!match || match[1].toLowerCase().includes('..')) return null
  return match[1]
}

export function projectFileSessionId(slug: string): string {
  return `${PROJECT_FILE_SESSION_ID_PREFIX}${slug}`
}

export function slugFromProjectFileSessionId(sessionId: string): string | null {
  if (!sessionId.startsWith(PROJECT_FILE_SESSION_ID_PREFIX)) return null
  const slug = sessionId.slice(PROJECT_FILE_SESSION_ID_PREFIX.length)
  return transcriptSlugFromFileName(`${slug}.md`) ? slug : null
}

export interface ParsedProjectTranscriptFile {
  title: string | null
  sourceLabel: string | null
  capturedAt: number | null
  /** Markdown body after the frontmatter block. */
  markdown: string
}

// No `m` flag: the opening fence must be at the very start of the document, so
// a mid-file `---` thematic break is never mistaken for frontmatter.
const FRONTMATTER_FENCE_PATTERN = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/
const FRONTMATTER_LINE_PATTERN = /^([A-Za-z][\w-]*)[ \t]*:[ \t]*(.*)$/

function unquoteScalar(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed[0]
  if ((quote === '"' || quote === "'") && trimmed.length >= 2 && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function parseCapturedAt(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^\d{10,}$/.test(trimmed)) {
    const numeric = Number(trimmed)
    return Number.isFinite(numeric) ? numeric : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/** Splits optional YAML-scalar frontmatter from the markdown body. */
export function parseProjectTranscriptFile(raw: string): ParsedProjectTranscriptFile {
  const normalized = raw.replace(/\r\n/g, '\n')
  const match = FRONTMATTER_FENCE_PATTERN.exec(normalized)
  if (!match) {
    return { title: null, sourceLabel: null, capturedAt: null, markdown: normalized }
  }

  let title: string | null = null
  let sourceLabel: string | null = null
  let capturedAt: number | null = null
  for (const line of match[1].split('\n')) {
    const entry = FRONTMATTER_LINE_PATTERN.exec(line.trim())
    if (!entry) continue
    const key = entry[1].toLowerCase()
    const value = unquoteScalar(entry[2])
    if (!value) continue
    if (key === 'title') title = value
    else if (key === 'source') sourceLabel = value
    else if (key === 'capturedat') capturedAt = parseCapturedAt(value)
  }

  return { title, sourceLabel, capturedAt, markdown: normalized.slice(match[0].length).replace(/^\n+/, '') }
}

const INLINE_LINK_PATTERN = /(?<!!)\[([^\]\n]*)\]\(\s*([^)\s]+)(?:\s+[^)]*)?\)/g
const LABEL_LINE_SUFFIX_PATTERN = /^(.*?)(?::(\d{1,7}))(?::(\d{1,7}))?$/
const FRAGMENT_LINE_PATTERN = /#L?(\d{1,7})$/
const URL_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/
const MARKDOWN_FENCE_LINE_PATTERN = /^[ \t]{0,3}([`~]{3,})/

function looksLikeProjectPath(target: string): boolean {
  if (!target) return false
  if (target.startsWith('#')) return false
  if (URL_SCHEME_PATTERN.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) return false
  return true
}

function tryDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function splitTargetAndFragment(target: string): { path: string; fragmentLine: number | null } {
  const hashIndex = target.indexOf('#')
  const path = hashIndex >= 0 ? target.slice(0, hashIndex) : target
  const fragment = hashIndex >= 0 ? target.slice(hashIndex) : ''
  const fragmentMatch = FRAGMENT_LINE_PATTERN.exec(fragment)
  return { path, fragmentLine: fragmentMatch ? Number(fragmentMatch[1]) : null }
}

/**
 * Unwraps standard links that point at project files into plain
 * `path[:line]` text. `resolveProjectRelativePath` receives the decoded target
 * path (relative or absolute) and returns the project-relative path when the
 * target is a real project file, otherwise null. Fenced code blocks and
 * images/web links are left untouched.
 */
export function normalizeProjectFileLinks(markdown: string, resolveProjectRelativePath: (targetPath: string) => string | null): string {
  const lines = markdown.split('\n')
  let fenceMarker: string | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fenceMatch = MARKDOWN_FENCE_LINE_PATTERN.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!fenceMarker) fenceMarker = fenceMatch[1]
      else if (marker === fenceMarker[0]) fenceMarker = null
      continue
    }
    if (fenceMarker) continue

    lines[index] = line.replace(INLINE_LINK_PATTERN, (full, label: string, rawTarget: string) => {
      const withoutFragment = tryDecodeUriComponent(rawTarget)
      if (!looksLikeProjectPath(withoutFragment)) return full
      const { path, fragmentLine } = splitTargetAndFragment(withoutFragment)
      const resolved = resolveProjectRelativePath(path)
      if (!resolved) return full

      const labelTrimmed = label.trim()
      const labelMatch = LABEL_LINE_SUFFIX_PATTERN.exec(labelTrimmed)
      const labelLine = labelMatch ? Number(labelMatch[2]) : null
      const labelPath = labelMatch ? resolveProjectRelativePath(labelMatch[1]) : null
      if (labelPath && labelPath === resolved && labelLine !== null) {
        // Label already reads `path:line` for the same file — keep it verbatim.
        return labelTrimmed
      }
      const lineValue = labelLine ?? fragmentLine
      return lineValue ? `${resolved}:${lineValue}` : resolved
    })
  }

  return lines.join('\n')
}

/**
 * The onboarding document auto-written next to transcript files so any tool (or
 * human) opening the directory learns the ingestion contract. Kept in shared so
 * renderer previews and the main-process writer stay identical.
 */
export function buildTranscriptReadmeContent(projectPath: string): string {
  const dirPath = `${projectTranscriptsDirPath(projectPath).replace(/\\/g, '/')}/${TRANSCRIPT_DIR_README_NAME}`
  return `# 转录目录 · .yworkbench/transcripts/

把会话记录、分析结论、排障过程等 Markdown 文档写进本目录，应用会自动解析为「项目文件」来源的转录记录，无需调用任何接口。

- **存储权威**：本目录的文件就是记录本身。新增文件 = 新增转录，修改文件 = 更新转录，删除文件 = 删除转录。
- 本 README 仅说明约定，**不会**被导入为转录记录。

## 文件约定

- 文件名：\`<slug>.md\`，slug 仅允许字母、数字、\`.\`、\`_\`、\`-\`（1–80 字符，如 \`2026-11-25-auth-refactor.md\`）。
- 每个 slug 对应一条稳定的转录记录；**重命名文件 = 新增一条记录并删除旧记录**。
- 以 \`.\` 或 \`~\` 开头的临时/草稿文件、非 \`.md\` 文件会被忽略。

## 文档头部（可选 frontmatter）

\`\`\`markdown
---
title: 鉴权重构会话记录
source: claude-code
---
\`\`\`

| 字段 | 含义 | 省略时 |
| --- | --- | --- |
| \`title\` | 记录标题 | 取正文第一个 \`# 标题\`，再无则取文件名 slug |
| \`source\` | 来源工具名 | 留空 |

记录时间由应用按文件创建/修改时间自动处理，**无需在文件里写时间字段**。

## 正文写法

- **代码引用**：用标准 Markdown 链接 \`[显示文本](路径)\`，路径是项目内真实存在的文件（相对或绝对均可）。解析时会转成应用内可点击引用，行号按以下优先级识别：显示文本尾部的 \`:行号\` → 链接 \`#L行号\` 片段 → 第 1 行。例如：

  - \`[src/core/shared/rules.ts:107](src/core/shared/rules.ts)\` → 跳到第 107 行
  - \`[rules.ts#L107](src/core/shared/rules.ts)\` → 同上
  - \`[src/core/shared/rules.ts](src/core/shared/rules.ts)\` → 跳到第 1 行

- **图形**：直接内联 \`<svg>\` 标记（流程图、时序图）或 Mermaid 代码块，应用会渲染。
- **代码块**：正常用 \`\`\` 围栏即可，应用会做语法高亮与结构化展示。
- 不指向项目内真实文件的链接、图片语法 \`![]()\`、代码块内容都保持原样。

## 应用内行为

- 应用启动、进入或刷新转录页时全量重扫本目录；文件变动后约半秒内自动同步。
- 外部工具随时可以写入，无需等待应用运行。

路径约定：\`${dirPath}\`
`
}
