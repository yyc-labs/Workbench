import { type AgentExclusions, listDirectoryEntries, readTextState } from './file-ops'
import { readLocalAgentSkillCatalog } from './skills'
import { buildLocalAgentToolPromptSection } from './tools/specs'

const MAX_AGENTS_MD_CHARS = 16_000
const MAX_OVERVIEW_ENTRIES = 200

async function readProjectAgentsRules(projectPath: string): Promise<string | null> {
  for (const fileName of ['AGENTS.md', 'AGENT.md']) {
    try {
      const state = await readTextState(projectPath, fileName)
      if (state && state.content.trim()) {
        const content = state.content.trim()
        return content.length > MAX_AGENTS_MD_CHARS ? `${content.slice(0, MAX_AGENTS_MD_CHARS)}\n… (truncated)` : content
      }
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

export async function buildLocalAgentSystemPrompt(projectPath: string, exclusions?: AgentExclusions, shellLabel?: string, options?: { supportsVision?: boolean; browserEnabled?: boolean; skillsRoot?: string | null }): Promise<string> {
  const rules = await readProjectAgentsRules(projectPath)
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
    '- Writes inside the project or home directory proceed directly; writes elsewhere (system directories, other drives) require user approval, and .git internals are limited to hooks/, info/, config and description. Never write into directories excluded by project settings. Do not print secrets or API keys.',
    '',
    'Tool rules (generated from the tool registry):',
    buildLocalAgentToolPromptSection(supportsVision, options?.browserEnabled === true),
    '',
    'Behaviour:',
    '- Batch independent read-only calls (list/read/search and app read tools) in a single response so they run in parallel.',
    '- Batch writes in a single response: different files run in parallel, and multiple replace_in_file calls on the same file are applied in order (same read sha). Prefer one write per file and combine same-file edits into one edits array.',
    '- For tasks with three or more distinct steps, publish a plan with update_plan first and refresh it as items finish, so the user can follow progress without reading the whole transcript.',
    '- Once you know which files matter, read all of them in one response instead of one file per step. Re-read a file only after you edited it or an edit failed.',
    '- Finish the planned edits before running checks, so each verification pass covers a whole batch of changes.',
    '- Verify with the smallest relevant checks: at most one type check and one test run per edit batch, and combine formatting with the style check in a single command. Never repeat a check that already passed unless you changed the code it covers.',
    '- Work in small, verifiable steps. Inspect files you touch and keep edits minimal and consistent with the existing style.',
    '- When the task is complete, answer with a concise summary of what changed and any follow-up the user should know. Reply in the user’s language.',
    '- If you cannot complete a step, explain the blocker instead of silently stopping.',
  ]
  if (rules) {
    sections.push('', 'Project rules from AGENTS.md (follow them):', rules)
  }
  return sections.join('\n')
}

export function buildLocalAgentUserPrompt(prompt: string): string {
  return prompt.trim()
}
