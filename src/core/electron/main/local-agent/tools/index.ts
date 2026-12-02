import type { LocalAgentCommandPolicy, LocalAgentLocale } from '../../../../shared/localAgent/types'
import type { AgentExclusions } from '../file-ops'
import { AgentToolError, resolveProjectCwd } from '../path-utils'
import type { LocalAgentAppToolResult, LocalAgentRunCommandResult } from '../protocol'
import { type BuiltinToolResult, executeFileTool } from './file-tools'
import { LOCAL_AGENT_TOOL_SPEC_BY_NAME } from './specs'

export { buildLocalAgentToolPromptSection, LOCAL_AGENT_TOOL_DEFINITIONS, LOCAL_AGENT_TOOL_SPECS } from './specs'

const MAX_COMMAND_LENGTH = 8_000
const MAX_DETAIL_CHARS = 30_000

export interface LocalAgentToolContext {
  projectPath: string
  locale: LocalAgentLocale
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  exclusions: AgentExclusions
  signal: AbortSignal
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number }) => Promise<boolean>
  /** Approved commands run in the main-process shell pool (one-shot fallback). */
  runCommand: (input: { command: string; cwdAbsolute: string; timeoutSec: number }) => Promise<LocalAgentRunCommandResult>
  /** app 工具在主进程执行（需求/转录/Git 服务在 main），worker 只负责转发。 */
  callAppTool: (name: string, args: Record<string, unknown>) => Promise<LocalAgentAppToolResult>
}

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

  const result = await context.runCommand({
    command,
    cwdAbsolute: cwd.absolute,
    timeoutSec,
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

async function runAppTool(name: string, args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  const result = await context.callAppTool(name, args)
  if (!result.ok) {
    const detail = result.code ? `[${result.code}] ${result.error ?? result.summary}` : (result.error ?? result.summary)
    throw new AgentToolError('APP_TOOL_FAILED', detail, result.code ? { appToolCode: result.code } : undefined)
  }
  return {
    ok: true,
    summary: result.summary,
    detail: result.detail ?? '',
    data: result.data ?? { ok: true, summary: result.summary },
  }
}

export async function executeLocalAgentTool(name: string, args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  const spec = LOCAL_AGENT_TOOL_SPEC_BY_NAME.get(name)
  if (!spec) throw new AgentToolError('UNKNOWN_TOOL', `unknown tool: ${name}`)
  if (spec.source === 'app') return await runAppTool(name, args, context)
  if (name === 'run_command') return await runCommandTool(args, context)
  return await executeFileTool(name, args, context.projectPath, context.maxFileWriteBytes, context.exclusions, context.locale)
}
