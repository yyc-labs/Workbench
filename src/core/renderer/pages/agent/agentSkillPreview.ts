import manifestRaw from '../../../../../skills/manifest.json?raw'
import runTasksEn from '../../../../../skills/run-tasks/SKILL.md?raw'
import runTasksZh from '../../../../../skills/run-tasks/SKILL.zh.md?raw'
import transcriptImport from '../../../../../skills/transcript-import/SKILL.md?raw'
import ysceneDiagnosticCodes from '../../../../../skills/yscene/references/diagnostic-codes.md?raw'
import ysceneExamples from '../../../../../skills/yscene/references/examples.md?raw'
import ysceneManifestSchema from '../../../../../skills/yscene/references/manifest-schema.md?raw'
import ysceneProtocol from '../../../../../skills/yscene/references/protocol.md?raw'
import ysceneEntry from '../../../../../skills/yscene/SKILL.md?raw'
import { expandManifestFiles, parseSkillManifest } from '../../../shared/agentSkillManifest'
import { LOCAL_AGENT_SKILL_IDS, type LocalAgentSkillId } from '../../../shared/localAgent/skills'

export type AgentSkillPreviewLocale = 'en-US' | 'zh-CN'

export interface AgentSkillPreviewFile {
  /** 相对 skills 根的路径，如 'yscene/references/protocol.md'。 */
  path: string
  label: string
  content: string
}

export interface AgentSkillPreview {
  id: LocalAgentSkillId
  title: string
  description: string
  /** 当前界面语言下的入口文件；参考文件从 files 里切换。 */
  entryPath: string
  files: AgentSkillPreviewFile[]
}

export interface AgentSkillFileGroup {
  /** 目录名（如 'references'）；根目录文件为 null。 */
  folder: string | null
  files: AgentSkillPreviewFile[]
}

/** 按首个路径段分组：根文件单独成组，子目录文件归入同名组，均保持文件清单里的出现顺序。 */
export function groupAgentSkillFilesByFolder(files: readonly AgentSkillPreviewFile[]): AgentSkillFileGroup[] {
  const groups: AgentSkillFileGroup[] = []
  const groupIndex = new Map<string | null, number>()
  for (const file of files) {
    const slash = file.label.indexOf('/')
    const folder = slash === -1 ? null : file.label.slice(0, slash)
    let index = groupIndex.get(folder)
    if (index === undefined) {
      index = groups.length
      groupIndex.set(folder, index)
      groups.push({ folder, files: [] })
    }
    groups[index].files.push(file)
  }
  return groups
}

// 技能正文全部通过 ?raw 从随包文件导入，和内置 Agent 读取的是同一份内容。
const RAW_SKILL_FILES: Record<string, string> = {
  'yscene/SKILL.md': ysceneEntry,
  'yscene/references/protocol.md': ysceneProtocol,
  'yscene/references/manifest-schema.md': ysceneManifestSchema,
  'yscene/references/diagnostic-codes.md': ysceneDiagnosticCodes,
  'yscene/references/examples.md': ysceneExamples,
  'transcript-import/SKILL.md': transcriptImport,
  'run-tasks/SKILL.md': runTasksEn,
  'run-tasks/SKILL.zh.md': runTasksZh,
}

function extractTitle(markdown: string, fallback: string): string {
  const heading = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim()
  return heading || fallback
}

/** 技能声明里的文件优先展示当前语言版本（run-tasks 有中英两份），参考文件排在入口后面。 */
export function buildAgentSkillPreviews(locale: AgentSkillPreviewLocale): AgentSkillPreview[] {
  const parsed = parseSkillManifest(manifestRaw)
  if (!parsed.ok) return []
  return LOCAL_AGENT_SKILL_IDS.flatMap((id) => {
    const entry = parsed.manifest.skills.find((skill) => skill.id === id)
    if (!entry) return []
    const paths = expandManifestFiles(entry, Object.keys(RAW_SKILL_FILES))
    const preferred = locale === 'zh-CN' ? paths.find((path) => path.endsWith('.zh.md')) : undefined
    const entryPath = preferred ?? entry.entry
    const ordered = [entryPath, ...paths.filter((path) => path !== entryPath)]
    const files = ordered.flatMap((path) => {
      const content = RAW_SKILL_FILES[path]
      if (content === undefined) return []
      return [{ path, label: path.slice(id.length + 1), content }]
    })
    if (files.length === 0) return []
    const entryFile = files.find((file) => file.path === entryPath) ?? files[0]
    return [
      {
        id,
        title: extractTitle(entryFile.content, id),
        description: locale === 'zh-CN' ? entry.summary.zh : entry.summary.en,
        entryPath: entryFile.path,
        files,
      },
    ]
  })
}
