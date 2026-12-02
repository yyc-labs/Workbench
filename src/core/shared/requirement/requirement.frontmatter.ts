import type { Requirement, RequirementDispatchMechanism, RequirementLink, RequirementPriority, RequirementSource, RequirementStatus } from '../types/requirement'
import { isSafeRequirementId } from './requirement.rules'

/**
 * Requirement file format: YAML-scalar frontmatter (flat keys, no nesting, so an
 * external editor or an agent can rewrite a field by hand) followed by the
 * Markdown body. References stay as standard `[]()` links in the body — the same
 * compatibility rule the transcript files follow — and are re-collected on read.
 */

const FRONTMATTER_FENCE_PATTERN = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/
const FRONTMATTER_LINE_PATTERN = /^([A-Za-z][\w-]*)[ \t]*:[ \t]*(.*)$/

const STATUSES: RequirementStatus[] = ['todo', 'scheduled', 'dispatched', 'verifying', 'done', 'dropped']
const PRIORITIES: RequirementPriority[] = ['high', 'normal', 'low']
const SOURCES: RequirementSource[] = ['manual', 'transcript', 'code-ref', 'imported']
const MECHANISMS: RequirementDispatchMechanism[] = ['startup-file', 'prompt-injection', 'local-agent', 'manual']

function pick<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function toNumber(value: string | undefined): number | null {
  if (!value) return null
  const parsed = Number(value.trim())
  return Number.isFinite(parsed) ? parsed : null
}

function unquote(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed[0]
  if ((quote === '"' || quote === "'") && trimmed.length >= 2 && trimmed.endsWith(quote)) return trimmed.slice(1, -1)
  return trimmed
}

function parseStringArray(value: string | undefined): string[] {
  if (!value) return []
  const raw = value.trim()
  if (!raw.startsWith('[') || !raw.endsWith(']')) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []
  } catch {
    return []
  }
}

function serializeScalar(value: string): string {
  return JSON.stringify(value)
}

/** Standard inline links only; images (`![]()`) are excluded on purpose. */
export function extractRequirementLinks(markdown: string): RequirementLink[] {
  const pattern = /(^|[^!])\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g
  const links: RequirementLink[] = []
  const seen = new Set<string>()
  for (;;) {
    const found = pattern.exec(markdown)
    if (!found) break
    const href = found[3].trim()
    if (!href || href.startsWith('#') || seen.has(href)) continue
    seen.add(href)
    links.push({ label: found[2].trim() || href, href })
  }
  return links
}

export function buildExcerpt(markdown: string, limit = 160): string {
  const plain = markdown
    .replace(/^#{1,6}[ \t].*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > limit ? `${plain.slice(0, limit)}…` : plain
}

export function serializeRequirement(requirement: Requirement): string {
  const lines = [
    '---',
    `id: ${serializeScalar(requirement.id)}`,
    `title: ${serializeScalar(requirement.title)}`,
    `status: ${requirement.status}`,
    `priority: ${requirement.priority}`,
    `tags: ${JSON.stringify(requirement.tags)}`,
    `source: ${requirement.source}`,
    `createdAt: ${requirement.createdAt}`,
    `updatedAt: ${requirement.updatedAt}`,
  ]
  if (requirement.scheduledAt !== null) lines.push(`scheduledAt: ${requirement.scheduledAt}`)
  if (requirement.dispatch) {
    lines.push(`dispatchAgent: ${serializeScalar(requirement.dispatch.agent)}`)
    lines.push(`dispatchTarget: ${serializeScalar(requirement.dispatch.targetProjectId)}`)
    lines.push(`dispatchMechanism: ${requirement.dispatch.mechanism}`)
    lines.push(`dispatchLaunched: ${requirement.dispatch.launched ? 'true' : 'false'}`)
    lines.push(`dispatchPackage: ${serializeScalar(requirement.dispatch.packagePath)}`)
    if (requirement.dispatch.threadId) lines.push(`dispatchThread: ${serializeScalar(requirement.dispatch.threadId)}`)
    lines.push(`dispatchedAt: ${requirement.dispatch.dispatchedAt}`)
  }
  lines.push('---', '')
  return `${lines.join('\n')}${requirement.contentMd.replace(/^\n+/, '')}`
}

export function parseRequirementFrontmatter(raw: string): { fields: Record<string, string>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n')
  const match = FRONTMATTER_FENCE_PATTERN.exec(normalized)
  if (!match) return { fields: {}, body: normalized }
  const fields: Record<string, string> = {}
  for (const line of match[1].split('\n')) {
    const entry = FRONTMATTER_LINE_PATTERN.exec(line)
    if (entry) fields[entry[1]] = unquote(entry[2])
  }
  return { fields, body: normalized.slice(match[0].length) }
}

/** Returns null for files that are not requirements (bad id, missing title). */
export function parseRequirementFile(raw: string, args: { projectId: string; fallbackId: string }): Requirement | null {
  const { fields, body } = parseRequirementFrontmatter(raw)
  const id = unquote(fields.id ?? '') || args.fallbackId
  if (!isSafeRequirementId(id)) return null
  const title = unquote(fields.title ?? '')
  if (!title) return null

  const createdAt = toNumber(fields.createdAt) ?? Date.now()
  const updatedAt = toNumber(fields.updatedAt) ?? createdAt
  const hasDispatch = Boolean(fields.dispatchAgent)
  const contentMd = body.trim()

  return {
    id,
    projectId: args.projectId,
    title,
    contentMd,
    status: pick(fields.status, STATUSES, 'todo'),
    priority: pick(fields.priority, PRIORITIES, 'normal'),
    tags: parseStringArray(fields.tags),
    scheduledAt: toNumber(fields.scheduledAt),
    source: pick(fields.source, SOURCES, 'manual'),
    dispatch: hasDispatch
      ? {
          agent: unquote(fields.dispatchAgent ?? ''),
          targetProjectId: unquote(fields.dispatchTarget ?? args.projectId),
          mechanism: pick(fields.dispatchMechanism, MECHANISMS, 'prompt-injection'),
          launched: fields.dispatchLaunched === 'true',
          packagePath: unquote(fields.dispatchPackage ?? ''),
          ...(unquote(fields.dispatchThread ?? '') ? { threadId: unquote(fields.dispatchThread ?? '') } : {}),
          dispatchedAt: toNumber(fields.dispatchedAt) ?? updatedAt,
        }
      : null,
    createdAt,
    updatedAt,
    links: extractRequirementLinks(contentMd),
    excerpt: buildExcerpt(contentMd),
  }
}
