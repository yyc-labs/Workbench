import { readTextState } from './file-ops'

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
    'Tool rules:',
    '1. Explore before editing: list_files / search_text / read_file.',
    '2. Never overwrite a file you have not read in this run. read_file returns a sha256; pass it as expectedSha256 to write_file or replace_in_file.',
    '3. If a write is rejected with PRECONDITION_FAILED, the file changed since you read it: re-read it, then retry. Never guess old content.',
    '4. Prefer replace_in_file for small edits; oldText must appear exactly once. Use write_file only for full rewrites or new files (mode=create).',
    '5. If read_file reports truncated, read the remaining line ranges before rewriting the whole file; never overwrite content you have not seen.',
    '6. Never write inside .git or directories excluded by project settings.',
    '7. run_command is available but every command needs user approval. Use it only when necessary (tests, build, git status) and explain why in the reason field. Command-caused file changes are not covered by the undo log.',
    '8. Do not print secrets or API keys. Do not run destructive commands such as deleting the project or wiping directories.',
    '',
    'Behaviour:',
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
