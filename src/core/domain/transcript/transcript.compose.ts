import { transcriptSlugFromFileName } from '../../shared/transcript/transcript.projectFiles'

/**
 * 转录文件约定（docs/todo/22 §9.2）：纯 Domain，只做 frontmatter 组装、
 * slug/文件名规则与冲突判定，不碰文件 IO（原子写与回读归 application）。
 * compose 与 shared 的 parseProjectTranscriptFile 必须往返等价（测试钉住）。
 */

export interface ComposeTranscriptInput {
  title: string
  sourceLabel?: string
  body: string
}

function needsQuoting(value: string): boolean {
  return !/^[A-Za-z0-9][A-Za-z0-9 .,_/:@+-]*$/.test(value) || value.includes(': ')
}

function frontmatterScalar(value: string): string {
  if (!needsQuoting(value)) return value
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** frontmatter 组装唯一实现：GUI 导出、CLI import、SKILL.md 说明三方同源。 */
export function composeProjectTranscriptMarkdown(input: ComposeTranscriptInput): string {
  const lines = ['---', `title: ${frontmatterScalar(input.title.trim())}`]
  const source = input.sourceLabel?.trim()
  if (source) lines.push(`source: ${frontmatterScalar(source)}`)
  lines.push('---', '')
  return `${lines.join('\n')}\n${input.body.replace(/^\n+/, '')}`
}

/** 标题 → 合法 slug（1–80 字符，transcriptSlugFromFileName 认可）；净化后为空则回退 'transcript'。 */
export function transcriptSlugFromTitle(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '')
    .slice(0, 80)
  return transcriptSlugFromFileName(`${cleaned || 'transcript'}.md`) ? cleaned || 'transcript' : 'transcript'
}

/** 本地时间 → `yyyymmdd-HHMMSS`（文件名时间戳段）。 */
export function transcriptTimestampSegment(date: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function transcriptFileName(slug: string, date: Date): string {
  return `${slug}-${transcriptTimestampSegment(date)}.md`
}

/** `--on-conflict new`：追加序号 `name-2.md`、`name-3.md`…；exists 由调用方注入。 */
export async function nextAvailableFileName(baseName: string, exists: (fileName: string) => Promise<boolean>): Promise<string> {
  if (!(await exists(baseName))) return baseName
  const dot = baseName.lastIndexOf('.')
  const stem = dot > 0 ? baseName.slice(0, dot) : baseName
  const extension = dot > 0 ? baseName.slice(dot) : '.md'
  for (let seq = 2; seq < 1000; seq += 1) {
    const candidate = `${stem}-${seq}${extension}`
    if (!(await exists(candidate))) return candidate
  }
  throw new Error(`unable to allocate a non-conflicting file name for ${baseName}`)
}
