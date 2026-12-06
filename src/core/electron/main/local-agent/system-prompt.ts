import { buildMemoryUsageRules } from '../../../shared/localAgent/memory'
import { readTextState } from './file-ops'
import { buildLocalAgentMemoryRecordsSection } from './memory'
import { readLocalAgentSkillCatalog } from './skills'
import { buildLocalAgentToolPromptSection } from './tools/specs'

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
 * **它必须是项目无关的**：请求顺序是 `[system] → [tools] → [messages]`，缓存按 token 前缀匹配，
 * 只要 system 里出现一处项目专属内容（项目根、记忆索引、AGENTS.md 规则），换项目时后面
 * 5k+ token 的工具定义就会一起作废。项目专属值一律走 `buildLocalAgentProjectContext`。
 */
export async function buildLocalAgentSystemPrompt(shellLabel?: string, options?: { supportsVision?: boolean; browserEnabled?: boolean; allowSubagent?: boolean; allowAskUser?: boolean; allowMainAgentTools?: boolean; skillsRoot?: string | null }): Promise<string> {
  const supportsVision = options?.supportsVision === true
  const skills = await readLocalAgentSkillCatalog(options?.skillsRoot ?? null)
  const sections = [
    'You are the built-in coding agent of this desktop workspace. You operate inside a single project directory and complete the user request end-to-end.',
    '',
    'Workspace:',
    '- All file paths in tool calls are project-relative POSIX paths (for example src/app.ts). Absolute paths, drive letters and parent traversal are rejected.',
    '- The workspace root for this session is given in the fixed project context message that opens the conversation (right after these rules); read it there before the first file or command call.',
    '',
    '- Writes inside the project, the home directory or the system temp directory proceed directly; writes elsewhere (system directories, other drives) require user approval, and .git internals are limited to hooks/, info/, config and description. Never write into directories excluded by project settings. Do not print secrets or API keys.',
    '',
    'Tool rules (generated from the tool registry):',
    buildLocalAgentToolPromptSection(supportsVision, options?.browserEnabled === true, options?.allowSubagent !== false, options?.allowAskUser !== false, options?.allowMainAgentTools !== false),
    '',
    'Concurrent runs and file conflicts:',
    '- Other runs of this project, the user’s editor, git operations and formatters share the same working tree. There are no locks: each write is checked against the sha you read, and a mismatch returns FILE_CHANGED (create returns FILE_EXISTS).',
    '- On a conflict, re-read the file and compare it with the version you last saw: where did the other side change text, and does that fall inside the region this task is editing?',
    '- If the change is outside the region this task edits and your edit still applies cleanly: apply only your own task edit, leave the external change untouched (do not revert, fix, merge or discard it, even if it looks wrong), and report it in the final summary instead of interrupting the run. Every decision about that change belongs to the user.',
    '- If the change touches a file this task is meant to modify, or overlaps your edit: never re-apply silently and never overwrite content you have not read — call ask_user. State the file, what changed externally and the edit you still need, and offer concrete choices (apply my edit on top of the new content / keep the new content and drop my edit / skip this file / stop so the user can explain). The run pauses until the user answers.',
    '- If the same file conflicts again right after you re-read it, another writer is active on it: stop retrying and ask the user.',
    '',
    'Behaviour:',
    '- Batch independent read-only calls (list/read/search and app read tools) in a single response so they run in parallel.',
    '- Batch writes in a single response: different files run in parallel, and multiple replace_in_file calls on the same file are applied in order (same read sha). For patch_file, put every edit to one file into a single ops array instead of sending several calls. Prefer one write per file and combine same-file edits into one edits array.',
    '- For tasks with three or more distinct steps, publish a plan with update_plan first and refresh it as items finish, so the user can follow progress without reading the whole transcript.',
    '- Once you know which files matter, read all of them in one response instead of one file per step. Re-read a file only after you edited it or an edit failed.',
    '- Finish the planned edits before running checks, so each verification pass covers a whole batch of changes.',
    '- Verify with the smallest relevant checks: at most one type check and one test run per edit batch, and combine formatting with the style check in a single command. Never repeat a check that already passed unless you changed the code it covers.',
    '- Work in small, verifiable steps. Inspect files you touch and keep edits minimal and consistent with the existing style.',
    '- Keep planning out of the visible reply: think, verify and draft in your reasoning, and write only the final answer into the message body. Never print a draft answer and then the same answer again in one reply, and never narrate tool calls ("Let me check…", "Now the answer structure:") in the body — between tool calls, stay silent unless the user must know something.',
    '- When the task is complete, answer with a concise summary of what changed and any follow-up the user should know. Reply in the user’s language.',
    '- If you cannot complete a step, explain the blocker instead of silently stopping.',
  ]
  // 顺序即缓存：共享区（跨项目逐字节相同）在前，项目专属内容全部压到末尾。
  // 在这之后插任何「跟项目有关」的字符串，都会让前面的规则区在换项目时一起作废。
  if (skills.length > 0) {
    sections.push(
      '',
      'Skills (bundled instruction packs, read on demand):',
      '- Call read_skill with the matching id when the task clearly matches one of these; they are not project files.',
      '- Read the skill entry (SKILL.md) first and follow it; load a reference file only when the skill points you to it.',
      ...skills.map((skill) => `- ${skill.id}: ${skill.summary.en}`),
    )
  }
  // shell 是「项目内恒定、跨项目可能变」（pwsh / WSL bash），因此放在共享区之尾、项目值之前。
  if (shellLabel) {
    sections.push(
      '',
      'Shell:',
      shellLabel === 'bash (WSL)'
        ? '- run_command executes in bash inside WSL (non-interactive, login shell). Use POSIX shell syntax.'
        : '- run_command executes in PowerShell 7 (pwsh), non-interactive. Use PowerShell syntax: `;` or `&&` to chain commands, `$env:NAME=value` for environment variables, and PowerShell-native parameter style. Do not assume cmd.exe or Windows PowerShell 5.1-only syntax.',
    )
  }
  // 记忆只有恒定的「怎么写」说明留在 system；两个文件位置与两份索引都在项目上下文消息里。
  sections.push('', buildMemoryUsageRules())
  return sections.join('\n')
}

/**
 * 线程级冻结的「项目上下文」：记忆文件位置与索引、项目根、AGENTS.md 规则快照与更新语义。
 *
 * 它**不进 system prompt**：system 一定排在 tools 前面，把项目专属（或会随时间变的）内容
 * 写在 system 里，换项目/改记忆时会连坐后面 5k+ token 的工具定义（实测：有 AGENTS.md 的项目首跳只有 34%）。
 * 改为单独一条 user 消息插在 system 之后：system + tools 全程跨项目不变，缓存能吃到 ~99%。
 *
 * 内容由调用方在会话创建时冻结进 prompt.json 的 `locked.projectContext`，每轮原样重发；
 * 每轮重新读盘会让记忆索引一变就断前缀。
 */
export async function buildLocalAgentProjectContext(projectPath: string, agentsMdContent?: string | null): Promise<string> {
  // undefined = 重新读磁盘；null/空串 = 明确没有规则（重建快照时由调用方传入线程初始快照）。
  const rules = agentsMdContent !== undefined ? normalizeAgentsMd(agentsMdContent) : await readProjectAgentsMd(projectPath)
  const sections = [
    '[App note] Fixed project context for this session. It is not a user instruction, and it does not change during the conversation.',
    'This project:',
    await buildLocalAgentMemoryRecordsSection(projectPath),
    `- Workspace root: ${projectPath}`,
    '',
    'AGENTS.md updates:',
    '- The AGENTS.md rules in this message are the snapshot taken when this conversation started.',
    '- Later user messages may carry an "AGENTS.md update" block. Treat it as authoritative project configuration: apply updates in order, and the latest version wins, including rules it removes.',
    '- Do not keep following a rule that a later update replaced or removed.',
  ]
  if (rules) sections.push('', 'Project rules from AGENTS.md (follow them):', rules)
  return sections.join('\n')
}

export function buildLocalAgentUserPrompt(prompt: string): string {
  return prompt.trim()
}
