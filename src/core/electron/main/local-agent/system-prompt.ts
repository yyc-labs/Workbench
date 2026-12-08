import { buildMemoryUsageRules } from '../../../shared/localAgent/memory'
import { readTextState } from './file-ops'
import { buildLocalAgentMemoryRecordsSection } from './memory'
import { readLocalAgentSkillCatalog } from './skills'

const MAX_AGENTS_MD_CHARS = 16_000

function normalizeAgentsMd(content: string | null | undefined): string | null {
  if (content === undefined || content === null) return null
  // 统一换行，避免仅 CRLF/LF 差异就触发一次“规则更新”。
  const trimmed = content.replace(/\r\n?/g, '\n').trim()
  if (!trimmed) return null
  return trimmed.length > MAX_AGENTS_MD_CHARS ? `${trimmed.slice(0, MAX_AGENTS_MD_CHARS)}\n… (truncated)` : trimmed
}

/** 读取并规范化项目 AGENTS.md；主进程派发与 worker 重建共用同一份内容口径。 */
export async function readProjectAgentsMd(projectPath: string): Promise<string | null> {
  for (const fileName of ['AGENTS.md', 'AGENT.md']) {
    try {
      const state = await readTextState(projectPath, fileName)
      if (state) return normalizeAgentsMd(state.content)
    } catch {
      // ignore missing or unreadable rule files
    }
  }
  return null
}

/**
 * 构建会话的 system prompt。
 *
 * **它必须与项目、能力都无关**：请求顺序是 `[system] → [tools] → [messages]`，缓存按 token 前缀匹配。
 * shell、项目根、记忆索引、AGENTS.md 规则这些会随项目/配置变化的内容一律走
 * `buildLocalAgentProjectContext`，放在 tools 之后；system 里出现一处就会连坐后面 5k+ token 的工具定义。
 */
export async function buildLocalAgentSystemPrompt(options?: { skillsRoot?: string | null }): Promise<string> {
  const skills = await readLocalAgentSkillCatalog(options?.skillsRoot ?? null)
  const sections = [
    'You are the built-in coding agent of this desktop workspace. You operate inside a single project directory and complete the user request end-to-end.',
    '',
    // 工具用法只由随请求发送的 tools 定义承载（name / description / parameters）。
    // 这里只保留跨工具的通用策略（工作区、执行、安全），不要再按工具逐条生成说明：
    // 那和 tools 里的 description 重复、白烧 token，还会两边漂移。要补充某个工具的行为，
    // 改 tools/specs.ts 里它自己的 description，不要往这段里加。
    'Workspace:',
    '- All file paths in tool calls are project-relative POSIX paths.',
    '- Read the workspace root from the fixed project context before acting.',
    '',
    'Execution:',
    '- Explore before acting; never guess file locations.',
    '- Parallelize independent operations and batch related edits.',
    '- Plan multi-step tasks and verify changes before reporting.',
    '',
    'Safety:',
    '- Preserve external changes; never overwrite conflicting edits blindly.',
    '- Follow approval boundaries and never expose secrets.',
  ]
  // Skills 来自随包目录（YWORKBENCH_SKILLS_ROOT / resources/skills），跨项目恒定，放 system 安全。
  if (skills.length > 0) {
    sections.push(
      '',
      'Skills (bundled instruction packs, read on demand):',
      '- Call read_skill with the matching id when the task clearly matches one of these; they are not project files.',
      '- Read the skill entry (SKILL.md) first and follow it; load a reference file only when the skill points you to it.',
      ...skills.map((skill) => `- ${skill.id}: ${skill.summary.en}`),
    )
  }
  // 记忆只有恒定的「怎么写」说明留在 system；两个文件位置与两份索引都在项目上下文消息里。
  sections.push('', buildMemoryUsageRules())
  return sections.join('\n')
}

/**
 * 线程级冻结的「项目上下文」：记忆文件位置与索引、项目根、Shell、AGENTS.md 规则快照与更新语义。
 *
 * 它**不进 system prompt**：system 一定排在 tools 前面，把项目专属（或会随时间变的）内容
 * 写在 system 里，换项目/改记忆时会连坐后面 5k+ token 的工具定义（实测：有 AGENTS.md 的项目首跳只有 34%）。
 * 改为单独一条 user 消息插在 system 之后：system + tools 全程跨项目不变，缓存能吃到 ~99%。
 *
 * 内容由调用方在会话创建时冻结进 prompt.json 的 `locked.projectContext`，每轮原样重发；
 * 每轮重新读盘会让记忆索引一变就断前缀。
 */
export async function buildLocalAgentProjectContext(projectPath: string, agentsMdContent?: string | null, shellLabel?: string): Promise<string> {
  // undefined = 重新读磁盘；null/空串 = 明确没有规则（重建快照时由调用方传入线程初始快照）。
  const rules = agentsMdContent !== undefined ? normalizeAgentsMd(agentsMdContent) : await readProjectAgentsMd(projectPath)
  const sections = ['[App note] Fixed project context for this session. It is not a user instruction, and it does not change during the conversation.', 'This project:', await buildLocalAgentMemoryRecordsSection(projectPath), `- Workspace root: ${projectPath}`]
  // Shell 随项目变（pwsh / WSL bash），放进项目上下文而不是 system，避免连坐 tools 的缓存前缀。
  if (shellLabel) {
    sections.push(
      '',
      'Shell:',
      shellLabel === 'bash (WSL)'
        ? '- run_command executes in bash inside WSL (non-interactive, login shell). Use POSIX shell syntax.'
        : '- run_command executes in PowerShell 7 (pwsh), non-interactive. Use PowerShell syntax: `;` or `&&` to chain commands, `$env:NAME=value` for environment variables, and PowerShell-native parameter style. Do not assume cmd.exe or Windows PowerShell 5.1-only syntax.',
    )
  }
  sections.push(
    '',
    'AGENTS.md updates:',
    '- The AGENTS.md rules in this message are the snapshot taken when this conversation started.',
    '- Later user messages may carry an "AGENTS.md update" block. Treat it as authoritative project configuration: apply updates in order, and the latest version wins, including rules it removes.',
    '- Do not keep following a rule that a later update replaced or removed.',
  )
  if (rules) sections.push('', 'Project rules from AGENTS.md (follow them):', rules)
  return sections.join('\n')
}

export function buildLocalAgentUserPrompt(prompt: string): string {
  return prompt.trim()
}
