import type { LocalAgentCommandPolicy } from '../../../../shared/localAgent/types'
import { runProjectCommand } from '../command-runner'
import type { AgentExclusions } from '../file-ops'
import { AgentToolError, resolveProjectCwd } from '../path-utils'
import { type BuiltinToolResult, executeFileTool } from './file-tools'

const MAX_COMMAND_LENGTH = 8_000
const MAX_DETAIL_CHARS = 30_000

export interface LocalAgentToolContext {
  projectPath: string
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  exclusions: AgentExclusions
  wslDistro: string
  preferredShell?: string
  signal: AbortSignal
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number }) => Promise<boolean>
}

type OpenAiToolDefinition = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

const PATH_PROPERTY = {
  type: 'string',
  description: 'Project-relative POSIX path, e.g. "src/index.ts". Never absolute.',
}

export const LOCAL_AGENT_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files and directories inside the project. Use this to discover the layout before reading.',
      parameters: {
        type: 'object',
        properties: {
          path: { ...PATH_PROPERTY, description: 'Directory to list; omit or "." for the project root.' },
          depth: { type: 'integer', description: 'Recursion depth 1-4 (default 2).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file. Always read before overwriting; the returned sha256 must be passed back as expectedSha256.',
      parameters: {
        type: 'object',
        properties: {
          path: PATH_PROPERTY,
          startLine: { type: 'integer', description: '1-based first line (optional).' },
          endLine: { type: 'integer', description: '1-based last line (optional).' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_text',
      description: 'Search the project for an exact text query. Returns file:line:column and a short excerpt.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Exact text to search for.' },
          includeGlobs: { type: 'array', items: { type: 'string' }, description: 'Optional include globs, e.g. ["src/**/*.ts"].' },
          caseSensitive: { type: 'boolean' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a text file. Overwrite requires expectedSha256 from a prior read_file; if the sha differs the write is rejected and you must re-read. Prefer replace_in_file for small edits.',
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
    },
  },
  {
    type: 'function',
    function: {
      name: 'replace_in_file',
      description: 'Replace exactly one occurrence of oldText with newText. Requires expectedSha256 from a prior read_file. Fails when oldText is not unique; include more context.',
      parameters: {
        type: 'object',
        properties: {
          path: PATH_PROPERTY,
          oldText: { type: 'string', description: 'Exact text copied from the current file.' },
          newText: { type: 'string' },
          expectedSha256: { type: 'string', description: 'sha256 returned by read_file.' },
        },
        required: ['path', 'oldText', 'newText', 'expectedSha256'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command inside the project. The user must approve every command, and command-caused file changes are not covered by the undo log. Use only when necessary (tests, build, git status).',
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
    },
  },
]

function truncateDetail(value: string): string {
  return value.length > MAX_DETAIL_CHARS ? `${value.slice(0, MAX_DETAIL_CHARS)}\n… (${value.length - MAX_DETAIL_CHARS} more chars)` : value
}

async function runCommandTool(args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  if (context.commandPolicy === 'disabled') {
    throw new AgentToolError('REJECTED', 'command execution is disabled in settings')
  }
  const command = typeof args.command === 'string' ? args.command.trim() : ''
  if (!command) throw new AgentToolError('INVALID_ARGS', 'command is required')
  if (command.length > MAX_COMMAND_LENGTH) throw new AgentToolError('INVALID_ARGS', `command is longer than ${MAX_COMMAND_LENGTH} chars`)
  const cwd = resolveProjectCwd(context.projectPath, args.cwd)
  const timeoutSec = Math.min(300, Math.max(5, Math.trunc(Number(args.timeoutSec) || 120)))
  const approved = await context.requestApproval({ command, cwd: cwd.relative || '.', timeoutSec })
  if (!approved) throw new AgentToolError('REJECTED', 'the user rejected this command')

  const result = await runProjectCommand({
    projectPath: context.projectPath,
    command,
    cwdAbsolute: cwd.absolute,
    timeoutSec,
    signal: context.signal,
    wslDistro: context.wslDistro,
    preferredShell: context.preferredShell,
  })
  const combined = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n')
  const ok = result.exitCode === 0 && !result.timedOut && !result.cancelled
  const statusText = result.cancelled ? 'cancelled' : result.timedOut ? 'timed out' : `exit ${result.exitCode ?? 'null'}`
  const modelOutput = combined.length > MAX_DETAIL_CHARS ? combined.slice(0, MAX_DETAIL_CHARS) : combined
  return {
    ok,
    code: ok ? undefined : result.timedOut ? 'COMMAND_TIMEOUT' : 'COMMAND_FAILED',
    summary: `${statusText} in ${(result.durationMs / 1000).toFixed(1)}s`,
    detail: truncateDetail(combined || '(no output)'),
    data: {
      ok,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      durationMs: result.durationMs,
      truncated: result.truncated || modelOutput.length < combined.length,
      output: modelOutput,
    },
  }
}

export async function executeLocalAgentTool(name: string, args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  if (name === 'run_command') return await runCommandTool(args, context)
  return await executeFileTool(name, args, context.projectPath, context.maxFileWriteBytes, context.exclusions)
}
