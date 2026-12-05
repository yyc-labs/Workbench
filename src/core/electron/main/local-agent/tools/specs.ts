import { LOCAL_AGENT_SKILL_IDS } from '../../../../shared/localAgent/skills'
import { LOCAL_AGENT_TOOL_DESCRIPTORS } from '../../../../shared/localAgent/types'
import { normalizeAgentRelativePath } from '../path-utils'
import { REGEX_METACHARACTER_CHARS } from './search-query'

/**
 * 本地 Agent 工具注册表（单一事实来源）：
 * 模型请求的 tools 定义和系统提示词里的工具规则都从这里派生，新增工具只需改本文件。
 */

export type LocalAgentToolSource = 'builtin' | 'app'

export interface LocalAgentToolSpec {
  name: string
  source: LocalAgentToolSource
  description: string
  parameters: Record<string, unknown>
  /** 注入系统提示词的工具规则；没有则只出现在 tools 定义里。 */
  promptNotes?: readonly string[]
  /** 需要模型支持视觉才能使用；按当前模型能力过滤工具定义与提示词。 */
  requiresVision?: boolean
  /** 只对主 Agent 有意义（例如会话命名）：子代理需要重新注入前缀时，定义与提示词规则一起摘掉；前缀可复用时保留定义，只在执行层拒绝。 */
  mainAgentOnly?: boolean
}

const PATH_PROPERTY = {
  type: 'string',
  description: 'Project-relative POSIX path, e.g. "src/index.ts", or an absolute path inside the permitted scope (project, home directory, system temp directory, files attached to this message).',
}

export const LOCAL_AGENT_TOOL_SPECS: readonly LocalAgentToolSpec[] = [
  {
    name: 'list_files',
    source: 'builtin',
    description: 'List files and directories inside the project, or an absolute directory in the permitted scope (home directory or an attached folder). Use this to discover the layout before reading.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...PATH_PROPERTY, description: 'Directory to list; omit or "." for the project root, or pass an absolute directory path.' },
        depth: { type: 'integer', description: 'Recursion depth 1-4 (default 2).' },
      },
      required: [],
    },
    promptNotes: ['Explore the project layout before reading or editing; do not guess file locations.'],
  },
  {
    name: 'read_file',
    source: 'builtin',
    description: 'Read a UTF-8 text file. Always read before overwriting; the returned sha256 must be passed back as expectedSha256.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...PATH_PROPERTY, description: 'Project-relative path for project files, or an absolute path for files in the home directory or attached to this message.' },
        startLine: { type: 'integer', description: '1-based first line (optional).' },
        endLine: { type: 'integer', description: '1-based last line (optional).' },
        tail: { type: 'boolean', description: 'Read a window from the end of the file instead of the start (optional).' },
        count: { type: 'integer', description: 'With tail: how many trailing lines to return (1-600, default 600).' },
      },
      required: ['path'],
    },
    promptNotes: [
      'Never overwrite a file you have not read in this run; read_file returns the sha256 you must pass back.',
      'totalLines counts real lines: a trailing newline does not add an extra line and an empty file reports 0; a startLine past the end fails with INVALID_ARGS instead of returning empty content.',
      'read_file and the write tools only accept UTF-8: other encodings (GBK/GB18030) fail with UNSUPPORTED_ENCODING, so convert the file to UTF-8 with a script and run_command instead of editing it in place.',
      'Pass tail: true (with count for a small window) to see the end of a large file without spending a read on discovering totalLines.',
      'If read_file reports truncated, read the remaining line ranges before rewriting the whole file; never overwrite content you have not seen.',
      'Absolute paths are readable across the project, the home directory, the system temp directory and files attached to a message; writes elsewhere need user approval, and binary files must be changed by writing a script and run_command.',
    ],
  },
  {
    name: 'read_image',
    source: 'builtin',
    description: 'View a PNG or JPEG image inside the project, the home directory, or attached to this message (screenshots, UI mockups, logos, photos). The tool returns a short text result; the image itself is added to the conversation so you can see it from the next turn on. Only PNG and JPEG are supported.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...PATH_PROPERTY, description: 'Project-relative path for project images, or an absolute path for images in the home directory or attached to this message.' },
      },
      required: ['path'],
    },
    requiresVision: true,
    promptNotes: [
      'read_image accepts only PNG and JPEG; do not attempt SVG, WebP, GIF or AVIF.',
      'Read images only when they matter to the task: each one stays in the context and costs tokens, and repeated reads of the same image are deduplicated.',
      'If read_image reports a budget or format error, explain it to the user instead of retrying variants.',
    ],
  },
  {
    name: 'read_skill',
    source: 'builtin',
    description: 'Load a bundled instruction skill on demand. Skills ship with the app (they are not project files); call this when the task clearly matches one, read its SKILL.md first and follow it. Pass file only to read a Markdown reference file the skill points to.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', enum: [...LOCAL_AGENT_SKILL_IDS], description: 'Skill id listed in the system prompt.' },
        file: { type: 'string', description: 'Optional Markdown path relative to the skill directory, e.g. "references/protocol.md". Defaults to the skill entry (SKILL.md).' },
      },
      required: ['id'],
    },
    promptNotes: ['Skills are bundled instruction packs, not project files; read_skill is the only way to load them.', 'Read the skill entry (SKILL.md) first and follow it; read a reference file only when the skill points you to it, and never read the same skill file twice in one run.'],
  },
  {
    name: 'ask_user',
    source: 'builtin',
    description:
      'Ask the user to settle concrete decisions. Send all the questions you need in one call (at most 5); each question offers 2-6 options and can allow multiple picks. Use it before starting when the readings of the request would lead to different code, or mid-run when an external file change conflicts with a core edit; the run waits for the answer. The chosen options come back verbatim, one list per question.',
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: 'One entry per decision you need settled, in the order you want them asked.',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'The decision, phrased in the user’s language.' },
              options: { type: 'array', items: { type: 'string' }, description: '2-6 candidate readings in the user’s language, ordered by preference: put the option you recommend first.' },
              multiple: { type: 'boolean', description: 'Allow more than one option to be picked for this question.' },
            },
            required: ['question', 'options'],
          },
        },
      },
      required: ['questions'],
    },
    promptNotes: [
      'When the request is genuinely ambiguous and the readings change the implementation, ask once — group every open decision into one call, mark multiple when several options can hold at the same time — instead of re-reading the codebase to guess.',
      'Order every question’s options by your preference and put the recommended one first; the user sees it marked as recommended.',
      'Mid-run, use ask_user when a write conflict touches a file this task is meant to modify or overlaps your edit: name the file, describe what changed externally, state the edit you still need, and offer concrete resolutions the user can pick.',
    ],
  },
  {
    name: 'run_subagent',
    source: 'builtin',
    description:
      'Delegate a self-contained task to a sub-agent. The sub-agent is a full agent with its own context and the current toolset (files, commands, browser, app tools); only its final report returns to this conversation. Use it to keep large intermediate results out of this context, or to explore several directions independently.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Complete, self-contained task instruction. The sub-agent cannot see this conversation, so include what it needs.' },
        context: { type: 'string', description: 'Optional background: known paths, prior findings, constraints or decisions the sub-agent should honour.' },
      },
      required: ['goal'],
    },
    promptNotes: [
      'The sub-agent starts a fresh context and cannot see this conversation: put everything it needs into goal and context.',
      'It cannot ask the user directly. Settle decisions in goal/context up front; if its report raises a question, ask the user yourself with ask_user.',
      'Use it when exploration would flood this context (broad codebase searches, long logs, multi-page browsing) or when several independent directions can run in parallel. Ask for a concise report with file paths or URLs.',
      'Sub-agents can write files and run commands under the same approvals; their changes appear in this run’s change list and undo.',
    ],
  },
  {
    name: 'search_text',
    source: 'builtin',
    description:
      'Search the project (or a directory / single file in the permitted scope such as the home directory) for a text query (exact by default, regex with regex=true). Returns file:line:column and a short excerpt; files_only lists matching paths. Result paths are project-relative (absolute when searching outside the project), so they can be passed straight to read_file.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to search for (regex pattern when regex=true).' },
        path: { ...PATH_PROPERTY, description: 'Optional directory or file to search: project-relative or an absolute path. Defaults to the project root.' },
        includeGlobs: { type: 'array', items: { type: 'string' }, description: 'Optional include globs, e.g. ["src/**/*.ts"]. Ignored when path points at a single file: that file is always searched.' },
        caseSensitive: { type: 'boolean' },
        regex: { type: 'boolean', description: 'Treat query as a regular expression (default false = exact text).' },
        filesOnly: { type: 'boolean', description: 'Return only the list of matching file paths.' },
      },
      required: ['query'],
    },
    promptNotes: [
      'Prefer search_text over reading whole directories to locate references quickly.',
      'Use files_only=true to get a file list first, then read only the relevant files; use regex=true for patterns like "function\\s+foo".',
      // 从 REGEX_METACHARACTER_CHARS 生成，避免文案与 0 命中判定两套口径。
      `A query containing ${REGEX_METACHARACTER_CHARS.join(' ')} is matched as literal text unless regex=true — a zero-hit result on such a query usually means regex was forgotten, not that the project lacks the code.`,
      'When path points at a single file, includeGlobs is ignored and that file is always searched.',
    ],
  },
  {
    name: 'update_plan',
    source: 'builtin',
    description: 'Publish or refresh the task plan shown to the user. Send the FULL list every time (snapshot semantics): each item has short content and a status (pending/in_progress/done). Call it before starting a multi-step task, then whenever an item changes state.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          maxItems: 30,
          items: {
            type: 'object',
            properties: {
              content: { type: 'string', description: 'Short task description in the user’s language.' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done'], description: 'Exactly one item should be in_progress at a time.' },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['items'],
    },
    promptNotes: [
      'For tasks with 3 or more distinct steps, publish the plan with update_plan first, then update item statuses as you finish each step — never mark an item done before the work actually happened.',
      'Before your final summary, bring the plan to a close: mark finished items done and remove or mark abandoned items.',
    ],
  },
  {
    name: 'write_file',
    source: 'builtin',
    description:
      'Create or overwrite a text file (project-relative or absolute within the permitted scope: project, home directory, system temp directory and attached files; other locations ask the user for approval). Overwrite requires expectedSha256 from a prior read_file; if the sha differs the write is rejected and you must re-read. Every overwrite is backed up before writing and can be undone. Prefer replace_in_file for small edits.',
    parameters: {
      type: 'object',
      properties: {
        path: PATH_PROPERTY,
        content: { type: 'string', description: 'Complete new file content (UTF-8).' },
        mode: { type: 'string', enum: ['create', 'overwrite'], description: 'create fails if the file exists; overwrite requires expectedSha256.' },
        expectedSha256: { type: 'string', description: 'sha256 returned by read_file. Required for overwrite.' },
      },
      required: ['path', 'content', 'mode'],
    },
    promptNotes: [
      'Use write_file only for full rewrites or new files.',
      "Overwriting keeps the file's existing EOL style (CRLF stays CRLF) and its BOM: pass content in either line ending and it is normalized to the file's own style before writing.",
      'On FILE_CHANGED, re-read and compare: if the external change is outside the region this task edits, preserve it in the new content and report it in the final summary without touching it further; if the file is one this task is meant to modify or the change overlaps your edit, use ask_user instead of overwriting.',
      'On FILE_EXISTS in create mode, another writer created this path: read it, then use ask_user to decide whether to keep it, merge, or overwrite.',
      'Writes to different files sent in the same response run in parallel; batch independent files together instead of one file per step.',
      'Binary files cannot be written directly: write a small script and run it with run_command instead.',
    ],
  },
  {
    name: 'replace_in_file',
    source: 'builtin',
    description:
      'Replace text in one file (project-relative or absolute within the permitted scope: project, home directory, system temp directory and attached files; other locations ask the user for approval). Pass either a single oldText/newText pair or an edits array applied in order (batch several replacements in one call). Every oldText must match exactly once. Requires expectedSha256 from a prior read_file; if the file changed on disk the call fails with FILE_CHANGED and you must re-read. Every edit is backed up before writing and can be undone.',
    parameters: {
      type: 'object',
      properties: {
        path: PATH_PROPERTY,
        oldText: { type: 'string', description: 'Exact text copied from the current file (single-edit form).' },
        newText: { type: 'string', description: 'Replacement text (single-edit form).' },
        edits: { type: 'array', maxItems: 50, items: { type: 'object', properties: { oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['oldText', 'newText'] }, description: 'Batch form: replacements applied in order; all succeed or nothing is written.' },
        expectedSha256: { type: 'string', description: 'sha256 returned by read_file. Required.' },
      },
      required: ['path', 'expectedSha256'],
    },
    promptNotes: [
      'Prefer replace_in_file for small edits; batch every edit to the same file into one edits array instead of many calls.',
      'Independent files can be edited in parallel in one response: send one replace_in_file per file rather than one file per step.',
      'oldText must appear exactly once, so include enough surrounding context.',
      "Line endings are matched loosely: oldText may use LF even when the file is CRLF, and newText is always written with the file's own EOL and BOM.",
      'On FILE_CHANGED, re-read and compare: re-apply your edit when the external change is outside the region this task edits, leaving that change untouched and reporting it in the final summary; if the file is one this task is meant to modify or the change overlaps your edit, use ask_user instead of retrying; never force-overwrite content you have not seen. If the same file conflicts twice, stop and ask.',
    ],
  },
  {
    name: 'patch_file',
    source: 'builtin',
    description:
      'Edit a text file by line number, or append to it, sending only the delta instead of the whole file content. Pass expectedSha256 from a prior read_file plus an ops array (append / insertBefore / insertAfter / replaceLines / deleteLines, at most 50 per call). Every line number refers to the version identified by expectedSha256, so the order of ops does not matter; all ops are validated first, and nothing is written if one fails. Overlapping ranges and an insert that falls inside a replaced range are rejected, and an empty file accepts only append. Prefer this over write_file / replace_in_file for large files, and for appending when the tail has no unique anchor. Requires expectedSha256; each patch is backed up before writing and can be undone.',
    parameters: {
      type: 'object',
      properties: {
        path: PATH_PROPERTY,
        expectedSha256: { type: 'string', description: 'sha256 returned by read_file, for the exact version the line numbers refer to. Required.' },
        ops: {
          type: 'array',
          maxItems: 50,
          description: 'Edits against the same base version: line numbers are 1-based in that version and the order of ops does not change the result (append always lands at the end).',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['append', 'insertBefore', 'insertAfter', 'replaceLines', 'deleteLines'] },
              line: { type: 'integer', description: '1-based anchor line for insertBefore / insertAfter.' },
              startLine: { type: 'integer', description: '1-based first line for replaceLines / deleteLines.' },
              endLine: { type: 'integer', description: '1-based last line (inclusive) for replaceLines / deleteLines.' },
              content: { type: 'string', description: 'Text to insert or replace with; required for every type except deleteLines. Pass real line breaks: the file EOL style is applied automatically.' },
            },
            required: ['type'],
          },
        },
      },
      required: ['path', 'expectedSha256', 'ops'],
    },
    promptNotes: [
      'Use patch_file for large files: it carries only the delta, so the file body never has to pass through the conversation.',
      "Use type 'append' to add text at the end without inventing an anchor; the file's EOL style and trailing-newline state are preserved.",
      'Line numbers refer to the version whose sha256 you pass: read the file (or the relevant range) first, and batch every edit to one file into a single ops array — separate patch_file calls on one file cannot be rebased onto each other, because a previous edit shifts the line numbers the next one would use. Within one ops array the order does not matter, so list hunks in whatever order you found them.',
      'On an empty file only append works (there is no line to anchor on); use write_file mode=overwrite when you have the full content.',
      'Anchor only on line numbers you actually saw in a read_file result for that version: when the read reported truncated: true, or you are reconstructing the file from memory of earlier steps, read the target range again first. A guessed line number that happens to be in range does not fail — it silently edits the wrong place.',
      'patch_file calls on different files in one response run in parallel; each returns the new sha256 and totalLines, so you can keep patching without re-reading.',
      'In the result, applied is how many ops actually ran, while added/removed are the line-level diff span between the old and new content: two hunks far apart report something like +8/-8 even when each changed a single line. Read applied for “how many ops”, and never treat added/removed as a change count.',
      'An out-of-range line or two overlapping ranges fail the whole call without writing anything, so a rejected patch means your coordinates were wrong: re-read the region before retrying.',
    ],
  },
  {
    name: 'delete_file',
    source: 'builtin',
    description:
      'Delete one file or one empty directory inside the permitted scope (project, home directory, system temp directory). Text files are backed up first so the delete can be undone; deleting a binary or oversized file cannot be undone and asks for approval. A symbolic link is removed as a link, leaving its target untouched. Non-empty directories are rejected (use run_command when a recursive delete is really needed). Never delete files the user did not ask about.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...PATH_PROPERTY, description: 'Project-relative path, or an absolute path inside the permitted scope (project, home directory, system temp directory).' },
      },
      required: ['path'],
    },
    promptNotes: [
      'Delete only files this task created or that the user explicitly asked to remove, and prefer the system temp directory for throwaway artifacts.',
      'Deleting a binary or oversized file cannot be undone and asks for approval; do it only when the user explicitly asked to remove that file.',
      'A symbolic link is deleted as a link; its target is not touched. A non-empty directory needs run_command with user approval.',
    ],
  },
  {
    name: 'memory_save',
    source: 'builtin',
    description: 'Save one durable memory entry: the title is the rule itself (one imperative sentence), the body carries why/evidence. Saving the same title again updates that entry in place. Project memory is local to this repository; user memory applies to every project and asks the user to confirm first.',
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['project', 'user'],
          description: 'project = this repository only. user = about the person, applies to every project (asks the user to confirm before writing).',
        },
        title: {
          type: 'string',
          description: 'The rule itself: one imperative sentence, at most 200 chars, no line breaks, no code.',
        },
        body: {
          type: 'string',
          description: 'Optional why/evidence in a few plain lines. No code blocks, no secrets, at most 2000 chars.',
        },
      },
      required: ['scope', 'title'],
    },
    promptNotes: [
      'memory_save writes the memory file for you: it creates the file and updates an entry with the same title in place. Prefer it over editing that file with write_file or patch_file.',
      'Use scope "project" for facts about this repository. Use scope "user" only when the user asks you to remember a preference about themselves: it applies to every project and asks them to confirm before anything is written.',
      'Save only durable facts the user asked you to remember or confirmed. A one-off task instruction is not memory, and a conclusion you inferred from the code is not memory until the user confirms it.',
    ],
  },

  {
    name: 'run_command',
    source: 'builtin',
    description:
      'Run a shell command inside the project. On Windows projects the shell is PowerShell 7 (pwsh); inside WSL projects it is bash. Read-only commands run automatically; risky commands ask the user; commands blocked by the safety policy fail with COMMAND_BLOCKED. Command-caused file changes are not covered by the undo log (a git checkpoint can restore them). Use only when necessary (tests, build, git status).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command line to execute.' },
        cwd: { type: 'string', description: 'Project-relative working directory (optional).' },
        timeoutSec: { type: 'integer', description: 'Timeout in seconds (5-300, default 120).' },
        reason: { type: 'string', description: 'Short reason shown to the user before approval.' },
      },
      required: ['command'],
    },
    promptNotes: [
      'run_command may ask for user approval depending on the risk policy; explain why in the reason field. If it fails with COMMAND_BLOCKED, never retry a reworded or split variant of the same operation — use ask_user to ask the human to run it manually.',
      'In the default auto policy only destructive commands (delete, kill, force push, publishing, privilege escalation) ask for approval; normal commands run directly.',
      'Command-caused file changes are not covered by the undo log, so prefer file tools for edits.',
      'Long-running processes (dev servers, watchers, docker compose up) must use app_start_run_task instead; run_command is for one-shot foreground commands.',
      'The shell is non-interactive: never run commands that wait for stdin (e.g. `python -`, `Read-Host`, interactive CLIs).',
      'Use the syntax of the project shell: PowerShell 7 (pwsh) on Windows projects, bash inside WSL. Do not mix cmd.exe-only or Windows PowerShell 5.1-only syntax into pwsh commands.',
      'Do not run destructive commands such as deleting the project or wiping directories, and do not print secrets or API keys.',
    ],
  },
  {
    name: 'app_git_diff',
    source: 'app',
    description: 'Read-only git overview. Without path returns the current branch and changed files; with path returns that file’s unified working-tree diff.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...PATH_PROPERTY, description: 'Optional file to diff; omit for a repository-wide overview.' },
      },
      required: [],
    },
    promptNotes: ['app_git_diff is read-only and needs no approval. Use it to see what changed before editing or summarizing, and to check whether the project is a git repository.'],
  },
  {
    name: 'app_set_thread_title',
    source: 'app',
    mainAgentOnly: true,
    description: 'Give the current conversation a short display title (shown in the sidebar history list, which otherwise falls back to the first line of the user’s message). Call it once, early, after you understand the user’s actual goal.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'At most 30 characters, in the user’s language: a noun phrase naming the task, e.g. “修复登录超时” or “Fix login timeout”. No quotes, punctuation tails, or full sentences.' },
      },
      required: ['title'],
    },
    promptNotes: [
      'Call app_set_thread_title once per conversation, as soon as the goal is clear. If you only realize late that you skipped it, still call it once: a title set late beats leaving the first user line as the conversation name.',
      'If it returns TITLE_LOCKED, the user renamed this conversation themselves: their title wins, never retry or work around it.',
    ],
  },
  {
    name: 'app_read_requirement',
    source: 'app',
    description: 'Read-only access to the project requirement pool. Without id lists requirement summaries; with id returns the full requirement content.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Requirement id from the summary list; omit to list summaries.' },
      },
      required: [],
    },
    promptNotes: ['app_read_requirement is read-only. Use ids from the summary list and do not invent requirement ids.'],
  },
  {
    name: 'app_search_transcripts',
    source: 'app',
    description: 'Read-only search over this project’s previous session transcripts (title and content). Returns short excerpts with transcript ids.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to look for in transcript titles and content.' },
        limit: { type: 'integer', description: 'Maximum matches 1-20 (default 5).' },
      },
      required: ['query'],
    },
    promptNotes: ['app_search_transcripts is read-only. Use it to recall earlier decisions instead of asking the user to repeat context.'],
  },
  {
    name: 'app_list_run_tasks',
    source: 'app',
    description: 'List the project’s configured run tasks with their state, published URL and warning. Read-only.',
    parameters: { type: 'object', properties: {}, required: [] },
    promptNotes: ['app_list_run_tasks is read-only. Call it before starting or stopping a task and reuse the returned task ids; never invent ids.'],
  },
  {
    name: 'app_start_run_task',
    source: 'app',
    description: 'Start a configured run task (dev server, database, watcher) in the project terminal. Waits until the task is ready or fails. Use this instead of run_command for long-running processes.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task id from app_list_run_tasks.' },
      },
      required: ['taskId'],
    },
    promptNotes: ['app_start_run_task is the only correct way to start dev servers or other never-ending processes; run_command is for one-shot commands.'],
  },
  {
    name: 'app_stop_run_task',
    source: 'app',
    description: 'Stop a running run task by id.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task id from app_list_run_tasks.' },
      },
      required: ['taskId'],
    },
    promptNotes: ['Stop a dev server you started before finishing when it was only needed for a check.'],
  },
  {
    name: 'app_get_run_task_output',
    source: 'app',
    description: 'Read the recent output (last 16 KB) of a run task, for example to inspect a running dev server or a failed startup.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task id from app_list_run_tasks.' },
      },
      required: ['taskId'],
    },
    promptNotes: ['Use app_get_run_task_output instead of tailing logs with run_command.'],
  },
  {
    name: 'browser_navigate',
    source: 'app',
    description: 'Open an http(s) URL in the shared browser session and wait for the page to load. Local project HTML files must use browser_open_file instead.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL without credentials.' },
      },
      required: ['url'],
    },
    promptNotes: [
      'Browser workflow: browser_navigate → browser_snapshot → act with the [eN] refs from that snapshot. Never invent refs or use CSS selectors.',
      'The page changes after navigation or dynamic updates: if an action fails with STALE_REF, call browser_snapshot again before acting.',
      'Use browser_wait_for instead of guessing delays, and browser_screenshot only when visual layout matters.',
      'You may be working inside a visible browser window shared with the user. Only tabs you opened are yours; never try to inspect or control the user’s own tabs.',
    ],
  },
  {
    name: 'browser_open_file',
    source: 'app',
    description: 'Open a project-local HTML file (.html/.htm) in the shared browser. Paths are project-relative; files outside the project are rejected.',
    parameters: {
      type: 'object',
      properties: {
        path: { ...PATH_PROPERTY, description: 'Project-relative path to an .html or .htm file.' },
        hash: { type: 'string', description: 'Optional anchor without #.' },
      },
      required: ['path'],
    },
    promptNotes: ['Use browser_open_file for static project HTML. Pages opened with file:// cannot use ES modules or fetch; run the project dev server with app_start_run_task and browse localhost for those.', 'Do not try to open file:// URLs through browser_navigate; it only accepts http(s).'],
  },
  {
    name: 'browser_snapshot',
    source: 'app',
    description: 'Return a compact accessibility-style tree of the active page. Interactive elements carry [eN] refs used by click/type/select; the result is truncated when very large.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    promptNotes: [
      'Call browser_snapshot after every navigation and after actions that change the page structure; refs from an older snapshot become stale.',
      'The tree is returned in data.snapshot and carries [eN] refs. Use those refs for click/type/select. If a page returns no refs, or an action fails with STALE_REF, fall back to role plus the visible accessible name (for example role "button", name "7").',
    ],
  },
  {
    name: 'browser_click',
    source: 'app',
    description: 'Click an element by its [eN] ref from browser_snapshot, or by an accessibility role plus visible name. The role/name fallback is used when the ref is stale and only clicks when exactly one visible element matches.',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Element ref like e12 from browser_snapshot (preferred).' },
        role: { type: 'string', description: 'Accessibility role for the fallback, e.g. button, link, textbox, checkbox, tab.' },
        name: { type: 'string', description: 'Visible accessible name for the fallback, e.g. "Sign in".' },
        doubleClick: { type: 'boolean', description: 'Double click when true.' },
      },
      required: [],
    },
    promptNotes: ['Prefer [eN] refs from the most recent snapshot. When you know a stable role and visible name, passing them as role/name lets the click survive a stale ref.', 'The role/name fallback refuses to click when several visible elements match, so fall back to a fresh browser_snapshot in that case.'],
  },
  {
    name: 'browser_type',
    source: 'app',
    description: 'Replace the value of a textbox/combobox (or contenteditable) identified by an [eN] ref; optionally submit with Enter or the form submit button.',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Element ref like e7 from browser_snapshot.' },
        text: { type: 'string', description: 'Text to fill (use empty string to clear).' },
        submit: { type: 'string', enum: ['enter', 'click'], description: 'Optional submit action after typing.' },
      },
      required: ['ref', 'text'],
    },
    promptNotes: ['Never type passwords, API keys or other secrets unless the user explicitly provided them for this task.'],
  },
  {
    name: 'browser_press_key',
    source: 'app',
    description: 'Press a keyboard key on the active page (for example Enter, Escape, ArrowDown).',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string', description: 'Playwright key name.' } },
      required: ['key'],
    },
  },
  {
    name: 'browser_select_option',
    source: 'app',
    description: 'Select one or more options in a native <select> identified by an [eN] ref.',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Select element ref.' },
        values: { type: 'array', items: { type: 'string' }, description: 'Option values or labels to select.' },
      },
      required: ['ref', 'values'],
    },
  },
  {
    name: 'browser_hover',
    source: 'app',
    description: 'Hover an element by ref to reveal menus or tooltips.',
    parameters: {
      type: 'object',
      properties: { ref: { type: 'string', description: 'Element ref.' } },
      required: ['ref'],
    },
  },
  {
    name: 'browser_scroll',
    source: 'app',
    description: 'Scroll the active page up/down by an amount, or jump to top/bottom.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'], description: 'Scroll direction.' },
        amount: { type: 'integer', description: 'Pixels for up/down (50-10000, default 600).' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'browser_wait_for',
    source: 'app',
    description: 'Wait until text is visible, a ref becomes visible, or a load state is reached.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Visible text to wait for.' },
        ref: { type: 'string', description: 'Element ref to wait for.' },
        loadState: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'] },
        timeoutMs: { type: 'integer', description: '100-30000, default 10000.' },
      },
      required: [],
    },
  },
  {
    name: 'browser_screenshot',
    source: 'app',
    description: 'Capture the viewport (or an element) as an image added to the conversation. Use it when layout or visual state matters.',
    parameters: {
      type: 'object',
      properties: {
        fullPage: { type: 'boolean', description: 'Capture the full scrollable page.' },
        ref: { type: 'string', description: 'Capture only this element.' },
      },
      required: [],
    },
    requiresVision: true,
    promptNotes: ['Screenshots stay in the context and cost tokens; take one when visual layout matters, otherwise rely on browser_snapshot.'],
  },
  {
    name: 'browser_tabs',
    source: 'app',
    description: 'List, open, switch or close browser tabs owned by this conversation.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'select', 'close'], description: 'Tab operation (default list).' },
        tabId: { type: 'string', description: 'Tab id for select/close.' },
        url: { type: 'string', description: 'Optional http(s) URL for action=new.' },
      },
      required: [],
    },
    promptNotes: ['Tabs are per conversation; do not assume tabs opened by other conversations exist.'],
  },
  {
    name: 'browser_close',
    source: 'app',
    description: 'Close every tab owned by this conversation. The browser process exits when idle.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
]

export const LOCAL_AGENT_TOOL_SPEC_BY_NAME: ReadonlyMap<string, LocalAgentToolSpec> = new Map(LOCAL_AGENT_TOOL_SPECS.map((spec) => [spec.name, spec]))

// 并发资格以 shared 描述符为准，界面能力卡片与运行调度共用同一份定义。
const READ_ONLY_TOOL_NAMES = new Set(LOCAL_AGENT_TOOL_DESCRIPTORS.filter((tool) => tool.parallelizable).map((tool) => tool.name))

/** 同一轮全是只读调用时可以并发执行。 */
export function isReadOnlyLocalAgentTool(name: string): boolean {
  return READ_ONLY_TOOL_NAMES.has(name)
}

/**
 * 写盘工具：按目标文件分组执行；不同文件并发，同文件编辑在组内串行。
 * 三个写工具都带 expectedSha256 且只改自己那一个路径，所以不同文件的写可以真并发。
 */
const PARALLEL_WRITE_TOOL_NAMES = new Set(['write_file', 'replace_in_file', 'patch_file'])

/**
 * 组内可沿用前一次落盘 sha 继续叠加的工具。只有 replace_in_file。
 * 它按文本锚点定位，同文件多处编辑叠加后仍然对齐；patch_file 用的是行号，
 * 前一次编辑一旦改变行数，后一次的坐标就错位——那会静静地改错行。
 * 所以同文件多个 patch_file 不进组，退回串行：第二个调用以 FILE_CHANGED 明确失败。
 */
const REBASABLE_WRITE_TOOL_NAMES = new Set(['replace_in_file'])

type ParallelWriteCall = { name: string; path: string; expectedSha256: string }

function parseParallelWriteCall(call: { name: string; arguments: string }): ParallelWriteCall | null {
  if (!PARALLEL_WRITE_TOOL_NAMES.has(call.name)) return null
  try {
    const args = JSON.parse(call.arguments) as { path?: unknown; expectedSha256?: unknown }
    return {
      name: call.name,
      path: normalizeAgentRelativePath(args.path).toLowerCase(),
      expectedSha256: typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : '',
    }
  } catch {
    return null
  }
}

export type LocalAgentParallelWriteGroup = {
  /** 原始调用下标，组内按顺序执行。 */
  indexes: number[]
  /** 同文件多调用共享的基线 sha（不同文件的单调用组为空串）。 */
  baseSha: string
}

export type LocalAgentParallelPlan = { mode: 'read-only' } | { mode: 'writes'; groups: LocalAgentParallelWriteGroup[] }

/**
 * 同一轮是否可并发，以及写盘调用如何分组。
 * 同文件的多处 replace_in_file 基于同一基线（expectedSha256 相同）时可同批提交：
 * 组内按顺序在前一次结果上继续应用，不同文件之间真正并发。
 * patch_file 可参与分组（不同文件并发），但同文件多调用必须是 REBASABLE_WRITE_TOOL_NAMES 里的工具。
 */
export function planLocalAgentToolCalls(toolCalls: ReadonlyArray<{ name: string; arguments: string }>): LocalAgentParallelPlan | null {
  if (toolCalls.length < 2) return null
  if (toolCalls.every((call) => isReadOnlyLocalAgentTool(call.name))) return { mode: 'read-only' }
  if (!toolCalls.every((call) => PARALLEL_WRITE_TOOL_NAMES.has(call.name))) return null
  const byPath = new Map<string, { calls: ParallelWriteCall[]; indexes: number[] }>()
  for (let index = 0; index < toolCalls.length; index += 1) {
    const parsed = parseParallelWriteCall(toolCalls[index])
    if (!parsed) return null
    const entry = byPath.get(parsed.path) ?? { calls: [], indexes: [] }
    entry.calls.push(parsed)
    entry.indexes.push(index)
    byPath.set(parsed.path, entry)
  }
  const groups: LocalAgentParallelWriteGroup[] = []
  for (const entry of byPath.values()) {
    if (entry.calls.length > 1) {
      const [first] = entry.calls
      if (!REBASABLE_WRITE_TOOL_NAMES.has(first.name) || !first.expectedSha256) return null
      if (!entry.calls.every((call) => REBASABLE_WRITE_TOOL_NAMES.has(call.name) && call.expectedSha256 === first.expectedSha256)) return null
    }
    groups.push({ indexes: entry.indexes, baseSha: entry.calls.length > 1 ? entry.calls[0].expectedSha256 : '' })
  }
  return { mode: 'writes', groups }
}

/** 同一轮的工具调用是否可以并发：全只读，或全部为文件写入（同文件编辑按基线串行叠加）。 */
export function canRunLocalAgentToolCallsInParallel(toolCalls: ReadonlyArray<{ name: string; arguments: string }>): boolean {
  return planLocalAgentToolCalls(toolCalls) !== null
}

export type OpenAiToolDefinition = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

function isSpecAvailable(spec: LocalAgentToolSpec, supportsVision: boolean, browserEnabled: boolean, allowSubagent: boolean, allowAskUser: boolean, allowMainAgentTools: boolean): boolean {
  if (spec.requiresVision && !supportsVision) return false
  if (spec.name.startsWith('browser_') && !browserEnabled) return false
  if (spec.name === 'run_subagent' && !allowSubagent) return false
  if (spec.name === 'ask_user' && !allowAskUser) return false
  if (spec.mainAgentOnly && !allowMainAgentTools) return false
  return true
}

/** 发给模型的 tools 定义；promptNotes 不进入请求体。浏览器工具按总开关整体下发给模型。 */
export function localAgentToolDefinitionsForModel(supportsVision: boolean, browserEnabled = false, allowSubagent = true, allowAskUser = true, allowMainAgentTools = true): readonly OpenAiToolDefinition[] {
  return LOCAL_AGENT_TOOL_SPECS.filter((spec) => isSpecAvailable(spec, supportsVision, browserEnabled, allowSubagent, allowAskUser, allowMainAgentTools)).map((spec) => ({
    type: 'function',
    function: { name: spec.name, description: spec.description, parameters: spec.parameters },
  }))
}

/** 全量定义（含视觉/浏览器/子代理工具），供不支持按模型过滤的调用方使用。 */
export const LOCAL_AGENT_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = localAgentToolDefinitionsForModel(true, true, true, true)

/** 系统提示词里的工具规则段落，由注册表派生，新增工具不需要再改提示词。 */
export function buildLocalAgentToolPromptSection(supportsVision = true, browserEnabled = false, allowSubagent = true, allowAskUser = true, allowMainAgentTools = true): string {
  const blocks: string[] = []
  for (const spec of LOCAL_AGENT_TOOL_SPECS) {
    if (!isSpecAvailable(spec, supportsVision, browserEnabled, allowSubagent, allowAskUser, allowMainAgentTools)) continue
    if (!spec.promptNotes?.length) continue
    blocks.push([`${spec.name}:`, ...spec.promptNotes.map((note) => `- ${note}`)].join('\n'))
  }
  return blocks.join('\n')
}
