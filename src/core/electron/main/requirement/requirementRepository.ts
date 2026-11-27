import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseRequirementFile, serializeRequirement } from '../../../shared/requirement/requirement.frontmatter'
import { projectRequirementsDirPath, REQUIREMENT_DIR_IGNORE_CONTENT, REQUIREMENT_DIR_IGNORE_FILE_NAME, requirementFilePath, requirementSlugFromFileName } from '../../../shared/requirement/requirement.rules'
import type { Requirement } from '../../../shared/types/requirement'

/**
 * Requirement storage: the `.yworkbench/requirements/*.md` files are the single
 * source of truth (no index mirror), so an agent or an external editor can add,
 * change, or delete a requirement and the app picks it up on the next read.
 * Writes go through tmp + rename so a crash never leaves a half-written file.
 */
export interface RequirementRepository {
  list: (projectPath: string) => Promise<Requirement[]>
  get: (projectPath: string, requirementId: string) => Promise<Requirement | null>
  save: (projectPath: string, requirement: Requirement) => Promise<void>
  remove: (projectPath: string, requirementId: string) => Promise<boolean>
  /** Creates the directory plus its self-contained ignore file. */
  ensureStorage: (projectPath: string) => Promise<string>
  dirPath: (projectPath: string) => string
}

function readFileSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

/** Directory listings are read fresh on every list; unreadable dir = empty pool. */
function scanRequirementFiles(projectPath: string): Requirement[] {
  const dirPath = projectRequirementsDirPath(projectPath)
  let entries: string[]
  try {
    entries = fs.readdirSync(dirPath)
  } catch {
    return []
  }

  const requirements: Requirement[] = []
  for (const entry of entries) {
    const slug = requirementSlugFromFileName(entry)
    if (!slug) continue
    const raw = readFileSafe(path.join(dirPath, entry))
    if (raw === null) continue
    // `projectId` is stamped by the service: the repository never reads config.
    const parsed = parseRequirementFile(raw, { projectId: '', fallbackId: slug })
    if (parsed) requirements.push(parsed)
  }
  return requirements
}

export function createRequirementRepository(): RequirementRepository {
  async function writeRequirementFile(filePath: string, requirement: Requirement): Promise<void> {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.tmp`
    await fs.promises.writeFile(tempPath, serializeRequirement(requirement), 'utf8')
    await fs.promises.rename(tempPath, filePath)
  }

  return {
    dirPath: (projectPath) => projectRequirementsDirPath(projectPath),

    ensureStorage: async (projectPath) => {
      const dirPath = projectRequirementsDirPath(projectPath)
      await fs.promises.mkdir(dirPath, { recursive: true })
      const ignorePath = path.join(dirPath, REQUIREMENT_DIR_IGNORE_FILE_NAME)
      // Write once: if the user later edits the ignore file we leave it alone.
      if (!fs.existsSync(ignorePath)) {
        await fs.promises.writeFile(ignorePath, REQUIREMENT_DIR_IGNORE_CONTENT, 'utf8')
      }
      return dirPath
    },

    list: async (projectPath) => scanRequirementFiles(projectPath),

    get: async (projectPath, requirementId) => {
      const raw = readFileSafe(requirementFilePath(projectRequirementsDirPath(projectPath), requirementId))
      if (raw === null) return null
      return parseRequirementFile(raw, { projectId: '', fallbackId: requirementId })
    },

    save: async (projectPath, requirement) => {
      await writeRequirementFile(requirementFilePath(projectRequirementsDirPath(projectPath), requirement.id), requirement)
    },

    remove: async (projectPath, requirementId) => {
      try {
        await fs.promises.unlink(requirementFilePath(projectRequirementsDirPath(projectPath), requirementId))
        return true
      } catch {
        return false
      }
    },
  }
}
