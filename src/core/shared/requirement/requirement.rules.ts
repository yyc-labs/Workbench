import { agentDispatchMarker } from '../agentHistory/dispatchMarker'
import { RUN_TASK_CONFIG_DIR_NAME } from '../runTasks'
import type { Requirement, RequirementScheduleMode, RequirementStatus } from '../types/requirement'

/**
 * Requirement pool conventions: one Markdown file per requirement under
 * `<project>/.yworkbench/requirements/<slug>.md`. The directory is local-only —
 * the app writes a self-contained `.gitignore` inside it instead of touching the
 * project root ignore file.
 */

export const REQUIREMENT_DIR_NAME = 'requirements'
export const REQUIREMENT_DIR_IGNORE_FILE_NAME = '.gitignore'
/**
 * Reserved agent id for dispatching into the built-in local agent.
 * Unlike CLI profiles this id never reaches an external binary — it starts a
 * local agent run and stores the bound thread id on the dispatch record.
 */
export const REQUIREMENT_LOCAL_AGENT_ID = 'local-agent'
/** Ignore everything in the directory except the ignore file itself. */
export const REQUIREMENT_DIR_IGNORE_CONTENT = '*\n!.gitignore\n'

const REQUIREMENT_README_NAME = 'README.md'
const REQUIREMENT_IGNORE_NAME = '.gitignore'
/** Windows refuses these device names regardless of extension. */
const RESERVED_FILE_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const SLUG_ALLOWED_PATTERN = /[^\p{Letter}\p{Number}._-]+/gu
const REQUIREMENT_SLUG_PATTERN = /^[\p{Letter}\p{Number}][\p{Letter}\p{Number}._-]{0,79}$/u

export function projectRequirementsDirPath(projectPath: string): string {
  return `${projectPath.replace(/[\\/]+$/, '')}/${RUN_TASK_CONFIG_DIR_NAME}/${REQUIREMENT_DIR_NAME}`
}

/**
 * `<slug>.md` is the only accepted file shape; README and dot-files are skipped.
 * Slugs stay readable (CJK allowed) but must not carry separators, whitespace,
 * trailing dots/dashes or device names, since the id doubles as the file name.
 */
export function requirementSlugFromFileName(fileName: string): string | null {
  const trimmed = fileName.trim()
  if (trimmed === REQUIREMENT_README_NAME || trimmed === REQUIREMENT_IGNORE_NAME) return null
  if (!trimmed.toLowerCase().endsWith('.md')) return null
  const slug = trimmed.slice(0, -3)
  if (!REQUIREMENT_SLUG_PATTERN.test(slug)) return null
  if (slug.includes('..') || /[.\s]$/.test(slug) || RESERVED_FILE_NAMES.test(slug)) return null
  return slug
}

/** Readable, filesystem-safe fragment of a title; falls back to `req`. */
export function requirementSlugFromTitle(title: string, maxLength = 40): string {
  const slug = title
    .normalize('NFKC')
    .replace(SLUG_ALLOWED_PATTERN, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+/, '')
    .replace(/[._-\s]+$/, '')
    .slice(0, maxLength)
    .replace(/[._-]+$/, '')
  if (!slug || RESERVED_FILE_NAMES.test(slug)) return 'req'
  return slug
}

/**
 * Requirement id = readable title fragment + hash. The id is allocated once at
 * creation and never follows later title edits, so agent-side references and
 * dispatch records keep pointing at an existing file.
 */
export function buildRequirementId(title: string, hash: string): string {
  const suffix =
    hash
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 6) || '0'
  return `${requirementSlugFromTitle(title)}-${suffix}`
}

export function requirementFileName(slug: string): string {
  return `${slug}.md`
}

/** Id doubles as the file name, so it must stay path-safe. */
export function isSafeRequirementId(value: string): boolean {
  return requirementSlugFromFileName(`${value}.md`) !== null
}

/**
 * Join a requirement file under `dirPath`, refusing anything that could escape
 * the directory — ids arrive from renderer payloads and external agent writes.
 */
export function requirementFilePath(dirPath: string, id: string): string {
  if (!isSafeRequirementId(id)) throw new Error(`Unsafe requirement id: ${id}`)
  return `${dirPath.replace(/[\\/]+$/, '')}/${requirementFileName(id)}`
}

export const REQUIREMENT_STATUS_ORDER: RequirementStatus[] = ['scheduled', 'dispatched', 'verifying', 'todo', 'done', 'dropped']

const ALLOWED_TRANSITIONS: Record<RequirementStatus, RequirementStatus[]> = {
  todo: ['scheduled', 'dispatched', 'done', 'dropped'],
  scheduled: ['todo', 'dispatched', 'done', 'dropped'],
  dispatched: ['todo', 'verifying', 'dropped'],
  verifying: ['dispatched', 'done', 'dropped'],
  done: ['todo', 'scheduled', 'verifying', 'dropped'],
  dropped: ['todo', 'scheduled'],
}

/**
 * `verifying` is only reachable from `dispatched`: that edge is what keeps
 * "派出去没人收尾" visible, which is the whole point of tracking dispatch.
 */
export function canMoveRequirementStatus(from: RequirementStatus, to: RequirementStatus): boolean {
  if (from === to) return true
  return ALLOWED_TRANSITIONS[from].includes(to)
}

function startOfDay(date: Date, hour = 0, minute = 0): number {
  const next = new Date(date)
  next.setHours(hour, minute, 0, 0)
  return next.getTime()
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

/** Nearest upcoming Saturday (today counts when it is already the weekend). */
function upcomingWeekendStart(date: Date): Date {
  const day = date.getDay()
  if (day === 0 || day === 6) return date
  return addDays(date, 6 - day)
}

/**
 * Schedule shortcuts resolve against the local clock; `tonight` is a same-day
 * marker with an evening timestamp so the list can group it under "today".
 */
export function resolveScheduleAt(mode: RequirementScheduleMode, now: Date = new Date()): number | null {
  switch (mode) {
    case 'today':
      return startOfDay(now)
    case 'tonight':
      return startOfDay(now, 20)
    case 'tomorrow':
      return startOfDay(addDays(now, 1))
    case 'dayAfterTomorrow':
      return startOfDay(addDays(now, 2))
    case 'weekend':
      return startOfDay(upcomingWeekendStart(now))
    case 'clear':
      return null
  }
}

export type RequirementDayBucket = 'overdue' | 'today' | 'week' | 'later' | 'unscheduled'

/** Grouping key for the timeline; only `scheduledAt` participates. */
export function requirementDayBucket(scheduledAt: number | null, now: Date = new Date()): RequirementDayBucket {
  if (scheduledAt === null) return 'unscheduled'
  const todayStart = startOfDay(now)
  const dayStart = startOfDay(new Date(scheduledAt))
  if (dayStart < todayStart) return 'overdue'
  if (dayStart === todayStart) return 'today'
  if (dayStart < startOfDay(addDays(now, 7))) return 'week'
  return 'later'
}

export function isRequirementOverdue(requirement: Pick<Requirement, 'status' | 'scheduledAt'>, now: Date = new Date()): boolean {
  if (requirement.status !== 'scheduled' || requirement.scheduledAt === null) return false
  return requirementDayBucket(requirement.scheduledAt, now) === 'overdue'
}

/**
 * The agent-facing brief. Kept in shared so the rendered package is covered by
 * the same tests as the file format, and so a manual fallback copy matches the
 * auto-launched prompt exactly.
 */
export function buildRequirementPrompt(requirement: Requirement, requirementsDirPath: string): string {
  const fileName = requirementFileName(requirement.id)
  const lines = [`${agentDispatchMarker(requirement.id)} 请处理下面这条项目需求，先读需求文件再动手：${requirementsDirPath}/${fileName}`, '', `# ${requirement.title}`, '', requirement.contentMd.trim() || '（需求正文为空，请先补充验收标准。）']
  if (requirement.links.length > 0) {
    lines.push('', '## 相关引用')
    for (const link of requirement.links) lines.push(`- [${link.label}](${link.href})`)
  }
  lines.push('', '## 要求', '- 完成后说明改动点与验证方式，便于回到需求池勾选「待验收 → 完成」。')
  return lines.join('\n').trim()
}
