import { type AgentExclusions, listDirectoryEntries, readTextState } from './file-ops'
import { buildLocalAgentMemorySection } from './memory'
import { readLocalAgentSkillCatalog } from './skills'
import { buildLocalAgentToolPromptSection } from './tools/specs'

const MAX_AGENTS_MD_CHARS = 16_000
const MAX_OVERVIEW_ENTRIES = 200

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

/** 仓库概览：depth≤2 的条目 + manifest 识别，控制在几百行内，不做全仓遍历。 */
async function buildProjectOverview(projectPath: string, exclusions: AgentExclusions): Promise<string | null> {
  try {
    const { entries, truncated } = await listDirectoryEntries(projectPath, '', 2, exclusions)
    if (entries.length === 0) return null
    const shown = entries.slice(0, MAX_OVERVIEW_ENTRIES)
    const manifests = new Set(['package.json', 'go.mod', 'Cargo.toml', 'pyproject.toml', 'requirements.txt', 'pom.xml', 'build.gradle', 'deno.json', 'composer.json'])
    const detected = shown.filter((entry) => !entry.endsWith('/') && manifests.has(entry.split('/').pop() ?? '')).map((entry) => entry.split('/').pop())
    const lines = [`- ${shown.join('\n- ')}`]
    if (truncated || entries.length > shown.length) lines.push(`… (${entries.length - shown.length} more entries; use list_files or search_text for the rest)`)
    if (detected.length > 0) lines.push(`- detected manifests: ${[...new Set(detected)].join(', ')}`)
    return lines.join('\n')
  } catch {
    return null
  }
}

export async function buildLocalAgentSystemPrompt(
  projectPath: string,
  exclusions?: AgentExclusions,
  shellLabel?: string,
  options?: { supportsVision?: boolean; browserEnabled?: boolean; allowSubagent?: boolean; allowAskUser?: boolean; allowMainAgentTools?: boolean; skillsRoot?: string | null; agentsMdContent?: string | null },
): Promise<string> {
  // undefined = 重新读磁盘；null/空串 = 明确没有规则（重建快照时由调用方传入）。
  const rules = options?.agentsMdContent !== undefined ? normalizeAgentsMd(options.agentsMdContent) : await readProjectAgentsMd(projectPath)
  const overview = exclusions ? await buildProjectOverview(projectPath, exclusions) : null
  const supportsVision = options?.supportsVision === true
  const skills = await readLocalAgentSkillCatalog(options?.skillsRoot ?? null)
  const sections = [
    'You are the built-in coding agent of this desktop workspace. You operate inside a single project directory and complete the user request end-to-end.',
    '',
    'Workspace:',
    `- Project root: ${projectPath}`,
    '- All file paths in tool calls are project-relative POSIX paths (for example src/app.ts). Absolute paths, drive letters and parent traversal are rejected.',
    ...(shellLabel
      ? [
          '',
          'Shell:',
          shellLabel === 'bash (WSL)'
            ? '- run_command executes in bash inside WSL (non-interactive, login shell). Use POSIX shell syntax.'
            : '- run_command executes in PowerShell 7 (pwsh), non-interactive. Use PowerShell syntax: `;` or `&&` to chain commands, `$env:NAME=value` for environment variables, and PowerShell-native parameter style. Do not assume cmd.exe or Windows PowerShell 5.1-only syntax.',
        ]
      : []),
    ...(skills.length > 0
      ? [
          '',
          'Skills (bundled instruction packs, read on demand):',
          '- Call read_skill with the matching id when the task clearly matches one of these; they are not project files.',
          '- Read the skill entry (SKILL.md) first and follow it; load a reference file only when the skill points you to it.',
          ...skills.map((skill) => `- ${skill.id}: ${skill.summary.en}`),
        ]
      : []),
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
  // 记忆索引：项目记忆 + 用户记忆的标题清单。正文按需读文件，不进 system prompt。
  // 放在 AGENTS.md 之前：项目规则优先于记忆，权威内容靠后。
  sections.push('', await buildLocalAgentMemorySection(projectPath))
  // 固定规则全部在前；项目自带的 AGENTS.md 快照放最后（会话内可能变化的内容尽量靠下）。
  sections.push(
    '',
    'AGENTS.md updates:',
    '- The AGENTS.md rules embedded in this system prompt are the snapshot taken when this conversation started.',
    '- Later user messages may carry an "AGENTS.md update" block. Treat it as authoritative project configuration: apply updates in order, and the latest version wins, including rules it removes.',
    '- Do not keep following a rule that a later update replaced or removed.',
  )
  if (rules) {
    sections.push('', 'Project rules from AGENTS.md (follow them):', rules)
  }
  return sections.join('\n')
}

export function buildLocalAgentUserPrompt(prompt: string): string {
  return prompt.trim()
}
