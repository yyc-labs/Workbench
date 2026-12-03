import { AgentToolError } from '../path-utils'
import { LocalAgentSkillError, readLocalAgentSkillFile } from '../skills'
import type { BuiltinToolResult } from './file-tools'

export interface SkillToolContext {
  /** 随包 skills 根目录；打包缺失时为 null，此时技能不可用。 */
  skillsRoot: string | null
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}

function errorCode(code: LocalAgentSkillError['code']): 'UNKNOWN_TOOL' | 'INVALID_ARGS' | 'FILE_NOT_FOUND' | 'FILE_ERROR' {
  switch (code) {
    case 'UNKNOWN_SKILL':
      return 'UNKNOWN_TOOL'
    case 'SKILL_FILE_INVALID':
      return 'INVALID_ARGS'
    case 'SKILL_FILE_NOT_FOUND':
      return 'FILE_NOT_FOUND'
    default:
      return 'FILE_ERROR'
  }
}

/** 按需读取内置技能：默认返回 SKILL.md，也可读该技能目录内声明的参考文件。 */
export async function readSkillTool(args: Record<string, unknown>, context: SkillToolContext): Promise<BuiltinToolResult> {
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (!id) throw new AgentToolError('INVALID_ARGS', 'id is required')
  const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined
  try {
    const skill = await readLocalAgentSkillFile(context.skillsRoot, id, file)
    return {
      ok: true,
      summary: `Read ${skill.file} (${formatBytes(skill.bytes)})`,
      detail: skill.content,
      data: { ok: true, id: skill.id, file: skill.file, content: skill.content, bytes: skill.bytes },
    }
  } catch (error) {
    if (error instanceof LocalAgentSkillError) throw new AgentToolError(errorCode(error.code), error.message)
    throw error
  }
}
