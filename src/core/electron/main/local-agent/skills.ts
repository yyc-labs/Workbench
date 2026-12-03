import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parseSkillManifest } from '../../../shared/agentSkillManifest'
import { isLocalAgentSkillId, LOCAL_AGENT_SKILL_IDS, type LocalAgentSkillCatalogEntry } from '../../../shared/localAgent/skills'

/** 单个 skill 文件上限：当前最大的 references 只有几 KB，超过说明不是技能正文。 */
export const MAX_SKILL_FILE_BYTES = 64 * 1024

export type LocalAgentSkillErrorCode = 'UNKNOWN_SKILL' | 'SKILL_UNAVAILABLE' | 'SKILL_FILE_NOT_FOUND' | 'SKILL_FILE_INVALID'

export class LocalAgentSkillError extends Error {
  constructor(
    readonly code: LocalAgentSkillErrorCode,
    message: string,
  ) {
    super(message)
  }
}

/**
 * 系统提示词里的技能目录：只取本地对话白名单内的条目，顺序按白名单固定。
 * 描述直接复用 manifest 的 summary，不再在代码里维护第二份文案。
 */
export async function readLocalAgentSkillCatalog(skillsRoot: string | null): Promise<LocalAgentSkillCatalogEntry[]> {
  if (!skillsRoot) return []
  let raw: string
  try {
    raw = await fs.readFile(path.join(skillsRoot, 'manifest.json'), 'utf8')
  } catch {
    return []
  }
  const parsed = parseSkillManifest(raw)
  if (!parsed.ok) return []
  const byId = new Map(parsed.manifest.skills.map((skill) => [skill.id, skill]))
  return LOCAL_AGENT_SKILL_IDS.flatMap((id) => {
    const skill = byId.get(id)
    if (!skill || !isLocalAgentSkillId(skill.id)) return []
    return [{ id, entry: skill.entry, summary: skill.summary }]
  })
}

/** file 只接受相对技能目录的 Markdown 路径；容忍模型把技能 id 也写进 file。 */
function normalizeSkillFilePath(id: string, raw: string): string | null {
  let value = raw.trim().replace(/\\/g, '/')
  if (!value) return null
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return null
  if (value === id) return null
  if (value.startsWith(`${id}/`)) value = value.slice(id.length + 1)
  if (!value.toLowerCase().endsWith('.md')) return null
  const segments = value.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null
  return value
}

export interface LocalAgentSkillFile {
  id: string
  /** 相对 skills 根的路径，如 'yscene/references/protocol.md'。 */
  file: string
  content: string
  bytes: number
}

/** 读取技能入口或它自己的参考文件；所有路径都必须落在 skills/<id>/ 内。 */
export async function readLocalAgentSkillFile(skillsRoot: string | null, id: string, file?: string): Promise<LocalAgentSkillFile> {
  if (!skillsRoot) throw new LocalAgentSkillError('SKILL_UNAVAILABLE', 'Skills are not available in this build.')
  const catalog = await readLocalAgentSkillCatalog(skillsRoot)
  const entry = catalog.find((skill) => skill.id === id)
  if (!entry) throw new LocalAgentSkillError('UNKNOWN_SKILL', `Unknown skill: ${id || '(empty)'}. Available skills: ${catalog.map((skill) => skill.id).join(', ') || '(none)'}`)

  const normalizedFile = file ? normalizeSkillFilePath(id, file) : null
  if (file && !normalizedFile) throw new LocalAgentSkillError('SKILL_FILE_INVALID', 'file must be a Markdown path inside the skill directory, for example "references/protocol.md".')
  const relative = normalizedFile ? `${id}/${normalizedFile}` : entry.entry

  const skillDir = path.resolve(skillsRoot, id)
  const target = path.resolve(skillsRoot, relative)
  if (target !== skillDir && !target.startsWith(`${skillDir}${path.sep}`)) {
    throw new LocalAgentSkillError('SKILL_FILE_INVALID', 'file must stay inside the skill directory.')
  }

  let stat
  try {
    stat = await fs.stat(target)
  } catch {
    throw new LocalAgentSkillError('SKILL_FILE_NOT_FOUND', `Skill file not found: ${relative}`)
  }
  if (!stat.isFile()) throw new LocalAgentSkillError('SKILL_FILE_NOT_FOUND', `Skill file not found: ${relative}`)
  if (stat.size > MAX_SKILL_FILE_BYTES) {
    throw new LocalAgentSkillError('SKILL_FILE_INVALID', `Skill file is larger than ${Math.round(MAX_SKILL_FILE_BYTES / 1024)} KB: ${relative}`)
  }
  const content = await fs.readFile(target, 'utf8')
  return { id, file: relative, content, bytes: stat.size }
}
