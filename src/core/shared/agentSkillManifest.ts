/**
 * Skill 权威清单（skills/manifest.json）的类型、解析与校验（docs/todo/22 §6.1）。
 * 手写校验而非 schema 库：manifest 是 CLI/GUI 双消费的稳定契约，错误要能逐条定位。
 */

export const SKILL_MANIFEST_VERSION = 1
export const SKILL_MANIFEST_FILE_NAME = 'manifest.json'

export interface SkillManifestEntry {
  id: string
  version: string
  summary: { zh: string; en: string }
  /** 相对 skills 根的入口文件，如 'yscene/SKILL.md'。 */
  entry: string
  /** 相对 skills 根的文件模式：精确路径或以 /** 结尾的目录通配。 */
  files: string[]
  /** 真实 agent id 名单；auto 是 CLI 目标解析策略，不是 agent 类型。 */
  agents: string[]
  /** 引用的命令面下限，doctor 交叉检查用。 */
  compatibleCliRange?: string
  /** 迁移自旧 skill 的 id。 */
  replaces?: string[]
}

export interface SkillManifest {
  manifestVersion: number
  skills: SkillManifestEntry[]
}

export interface ManifestDiagnostic {
  code: string
  message: string
  path: string
}

export type ManifestParseResult = { ok: true; manifest: SkillManifest; diagnostics: ManifestDiagnostic[] } | { ok: false; manifest: null; diagnostics: ManifestDiagnostic[] }

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION_PATTERN = /^\d+(\.\d+){0,3}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseSkillManifest(raw: string): ManifestParseResult {
  const diagnostics: ManifestDiagnostic[] = []
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (error) {
    return { ok: false, manifest: null, diagnostics: [{ code: 'manifest.invalid-json', message: error instanceof Error ? error.message : String(error), path: '' }] }
  }
  if (!isRecord(json)) {
    return { ok: false, manifest: null, diagnostics: [{ code: 'manifest.not-object', message: 'Manifest root must be an object', path: '' }] }
  }

  if (json.manifestVersion !== SKILL_MANIFEST_VERSION) {
    diagnostics.push({ code: 'manifest.version-unsupported', message: `manifestVersion must be ${SKILL_MANIFEST_VERSION}, got ${JSON.stringify(json.manifestVersion)}`, path: 'manifestVersion' })
  }
  if (!Array.isArray(json.skills)) {
    diagnostics.push({ code: 'manifest.skills-missing', message: 'skills must be an array', path: 'skills' })
  }

  const skills: SkillManifestEntry[] = []
  const seenIds = new Set<string>()
  if (Array.isArray(json.skills)) {
    json.skills.forEach((item, index) => {
      const basePath = `skills[${index}]`
      if (!isRecord(item)) {
        diagnostics.push({ code: 'manifest.skill.not-object', message: 'skill entry must be an object', path: basePath })
        return
      }
      const entry = parseSkillEntry(item, basePath, diagnostics)
      if (!entry) return
      if (seenIds.has(entry.id)) {
        diagnostics.push({ code: 'manifest.skill.duplicate-id', message: `duplicate skill id "${entry.id}"`, path: `${basePath}.id` })
        return
      }
      seenIds.add(entry.id)
      skills.push(entry)
    })
  }

  if (diagnostics.length > 0) return { ok: false, manifest: null, diagnostics }
  return { ok: true, manifest: { manifestVersion: SKILL_MANIFEST_VERSION, skills }, diagnostics }
}

function parseSkillEntry(item: Record<string, unknown>, basePath: string, diagnostics: ManifestDiagnostic[]): SkillManifestEntry | null {
  const id = typeof item.id === 'string' ? item.id : ''
  if (!ID_PATTERN.test(id)) {
    diagnostics.push({ code: 'manifest.skill.bad-id', message: `skill id must match ${ID_PATTERN}`, path: `${basePath}.id` })
    return null
  }
  const version = typeof item.version === 'string' ? item.version : ''
  if (!VERSION_PATTERN.test(version)) {
    diagnostics.push({ code: 'manifest.skill.bad-version', message: `skill version must be dotted numbers, got "${version}"`, path: `${basePath}.version` })
    return null
  }
  const summary = isRecord(item.summary) ? item.summary : null
  if (!summary || typeof summary.zh !== 'string' || typeof summary.en !== 'string' || !summary.zh || !summary.en) {
    diagnostics.push({ code: 'manifest.skill.bad-summary', message: 'summary must provide non-empty zh and en', path: `${basePath}.summary` })
    return null
  }
  const entry = typeof item.entry === 'string' ? item.entry : ''
  if (!entry.startsWith(`${id}/`)) {
    diagnostics.push({ code: 'manifest.skill.entry-outside-dir', message: `entry must live under "${id}/"`, path: `${basePath}.entry` })
    return null
  }
  if (!Array.isArray(item.files) || item.files.length === 0 || !item.files.every((file) => typeof file === 'string' && file.startsWith(`${id}/`))) {
    diagnostics.push({ code: 'manifest.skill.bad-files', message: `files must be a non-empty string array under "${id}/"`, path: `${basePath}.files` })
    return null
  }
  if (!Array.isArray(item.agents) || item.agents.length === 0 || !item.agents.every((agent) => typeof agent === 'string' && agent.length > 0)) {
    diagnostics.push({ code: 'manifest.skill.bad-agents', message: 'agents must be a non-empty string array', path: `${basePath}.agents` })
    return null
  }
  const compatibleCliRange = typeof item.compatibleCliRange === 'string' ? item.compatibleCliRange : undefined
  const replaces = Array.isArray(item.replaces) ? item.replaces.filter((value): value is string => typeof value === 'string') : []
  return { id, version, summary: { zh: summary.zh, en: summary.en }, entry, files: item.files as string[], agents: item.agents as string[], compatibleCliRange, replaces }
}

/** 把 files 模式展开为相对 skills 根的文件清单（对给定清单做纯匹配）。 */
export function expandManifestFiles(entry: SkillManifestEntry, availableFiles: readonly string[]): string[] {
  const matched = new Set<string>()
  for (const pattern of entry.files) {
    if (pattern.endsWith('/**')) {
      const dir = pattern.slice(0, -3)
      for (const file of availableFiles) {
        if (file === dir || file.startsWith(`${dir}/`)) matched.add(file)
      }
    } else if (availableFiles.includes(pattern)) {
      matched.add(pattern)
    }
  }
  return Array.from(matched).sort()
}

/** 点分数字版本比较：a<b → -1，a=b → 0，a>b → 1。缺段按 0。 */
export function compareSkillVersion(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return 0
}
