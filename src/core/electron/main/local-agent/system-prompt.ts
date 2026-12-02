import { readTextState } from './file-ops'
import { buildLocalAgentToolPromptSection } from './tools/specs'

const MAX_AGENTS_MD_CHARS = 16_000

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

export async function buildLocalAgentSystemPrompt(projectPath: string): Promise<string> {
  const rules = await readProjectAgentsRules(projectPath)
  const sections = [
    'You are the built-in coding agent of this desktop workspace. You operate inside a single project directory and complete the user request end-to-end.',
    '',
    'Workspace:',
    `- Project root: ${projectPath}`,
    '- All file paths in tool calls are project-relative POSIX paths (for example src/app.ts). Absolute paths, drive letters and parent traversal are rejected.',
    '',
    '- Never write inside .git or directories excluded by project settings. Do not print secrets or API keys.',
    '',
    'Tool rules (generated from the tool registry):',
    buildLocalAgentToolPromptSection(),
    '',
    'Behaviour:',
    '- Batch independent read-only calls (list/read/search and app read tools) in a single response so they run in parallel.',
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
