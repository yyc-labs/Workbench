import { createHash } from 'node:crypto'
import type { ApprovalQuestion } from '../../../../shared/approval/types'
import { resolveCommandDecision } from '../../../../shared/localAgent/commandPolicy'
import type { LocalAgentCommandRule } from '../../../../shared/localAgent/commandRules'
import type { LocalAgentChangeScope, LocalAgentCommandPolicy, LocalAgentLocale } from '../../../../shared/localAgent/types'
import type { AgentExclusions } from '../file-ops'
import { AgentToolError, resolveProjectCwd } from '../path-utils'
import type { LocalAgentAppToolResult, LocalAgentAskUserOutcome, LocalAgentRunCommandResult } from '../protocol'
import { type BuiltinToolResult, executeFileTool } from './file-tools'
import { type AgentImageAccess, MAX_BROWSER_SCREENSHOT_BYTES, MAX_BROWSER_SCREENSHOTS_PER_RUN, readImage } from './image-tools'
import { memorySaveTool } from './memory-tools'
import { readSkillTool } from './skill-tools'
import { LOCAL_AGENT_TOOL_SPEC_BY_NAME } from './specs'

export { LOCAL_AGENT_TOOL_DEFINITIONS, LOCAL_AGENT_TOOL_SPECS } from './specs'

const MAX_COMMAND_LENGTH = 8_000
const MAX_DETAIL_CHARS = 30_000

export interface LocalAgentToolContext {
  projectPath: string
  locale: LocalAgentLocale
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  commandAllowPatterns: readonly string[]
  commandDenyPatterns: readonly string[]
  /** 项目级信任规则：命中的 dangerous 命令在 auto 档直接执行（critical 不在其中）。 */
  commandProjectRules: readonly LocalAgentCommandRule[]
  exclusions: AgentExclusions
  signal: AbortSignal
  /** 用户本次运行显式附带的项目外文件：读写均放行。 */
  readableAbsolutePaths?: readonly string[]
  /** 本应用 local-agent 存储根目录：文件工具只读。 */
  localAgentStorageDir?: string
  /** 项目/主目录之外的写入审批；拒绝时写入直接失败。 */
  requestFileWrite?: (input: { path: string; operation?: 'write' | 'delete'; permanent?: boolean }) => Promise<boolean>
  /** 写前备份：先落备份再写盘，返回改动 seq。 */
  prepareWrite?: (input: { path: string; scope: LocalAgentChangeScope; backupContent: string | null }) => Promise<number>
  /** 随包 skills 根目录；read_skill 按需读取白名单技能。 */
  skillsRoot: string | null
  /** read_image 的额度、去重与落盘通道；由主循环按 run 维护。 */
  imageAccess?: AgentImageAccess
  /** 命令实际使用的 shell 标签（pwsh / bash (WSL)），随审批卡与工具卡展示。 */
  shellLabel?: string
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number; danger?: boolean; shell?: string }) => Promise<boolean>
  /** 需求有歧义时经公共审批通道问用户，按顺序返回每题选中原文，另带用户单独写的一句补充；跳过返回 null。 */
  askUser: (input: { questions: ApprovalQuestion[] }) => Promise<LocalAgentAskUserOutcome | null>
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
  // 风险分级 → 执行决策：auto 放行只读与（受信任开关约束的）常规命令，critical 永不执行。
  const outcome = resolveCommandDecision({
    command,
    policy: context.commandPolicy,
    allowPatterns: context.commandAllowPatterns,
    denyPatterns: context.commandDenyPatterns,
    projectRules: context.commandProjectRules,
  })
  if (outcome.decision === 'block') {
    throw new AgentToolError('COMMAND_BLOCKED', `this command is refused by the safety policy (${outcome.reason}). Do not retry a reworded variant; use ask_user to ask the human to run it manually.`, { riskLevel: outcome.level })
  }
  if (outcome.decision === 'ask') {
    const approved = await context.requestApproval({ command, cwd: cwd.relative || '.', timeoutSec, danger: outcome.level === 'dangerous', shell: context.shellLabel })
    if (!approved) throw new AgentToolError('REJECTED', 'the user rejected this command')
  }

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

async function askUserTool(args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  const rawQuestions = Array.isArray(args.questions) ? args.questions : []
  if (rawQuestions.length === 0) throw new AgentToolError('INVALID_ARGS', 'questions is required')
  const questions: ApprovalQuestion[] = []
  for (const raw of rawQuestions.slice(0, 5)) {
    if (!raw || typeof raw !== 'object') throw new AgentToolError('INVALID_ARGS', 'each question must be an object')
    const item = raw as Record<string, unknown>
    const question = typeof item.question === 'string' ? item.question.trim() : ''
    if (!question) throw new AgentToolError('INVALID_ARGS', 'question text is required')
    const options = (Array.isArray(item.options) ? item.options : []).filter((option): option is string => typeof option === 'string' && Boolean(option.trim())).map((option) => option.trim())
    if (options.length < 2) throw new AgentToolError('INVALID_ARGS', 'each question needs at least two choices')
    questions.push({ question, options: options.slice(0, 6), ...(item.multiple === true ? { multiple: true } : {}) })
  }
  const outcome = await context.askUser({ questions })
  if (outcome === null) {
    return {
      ok: true,
      summary: 'the user skipped the questions',
      detail: '用户跳过了这些问题，请自己定一个并说明理由。',
      data: { ok: true, answered: false, questions: questions.map((item) => item.question) },
    }
  }
  const paired = questions.map((item, index) => ({ question: item.question, answer: outcome.answers[index] ?? [] }))
  // 补充说明不属于任何一题：结果里单开一行，不和某一题的答案混在一起。
  const note = outcome.supplement
  const answeredCount = paired.filter((item) => item.answer.length > 0).length
  return {
    ok: true,
    summary: note ? `user answered ${answeredCount}/${paired.length} question(s) and added a note` : `user answered ${paired.length} question(s)`,
    detail: [...paired.map((item) => `${item.question} → ${item.answer.length > 0 ? item.answer.join('、') : '(未答)'}`), ...(note ? [`用户补充（不属于任何一题）：${note}`] : [])].join('\n'),
    data: { ok: true, answered: true, answers: paired, ...(note ? { userNote: note } : {}) },
  }
}

async function runAppTool(name: string, args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  const result = await context.callAppTool(name, args)
  if (!result.ok) {
    const detail = result.code ? `[${result.code}] ${result.error ?? result.summary}` : (result.error ?? result.summary)
    throw new AgentToolError('APP_TOOL_FAILED', detail, result.code ? { appToolCode: result.code } : undefined)
  }
  const image = await injectAppToolImage(result.image, context.imageAccess)
  return {
    ok: true,
    summary: result.summary,
    detail: result.detail ?? '',
    data: result.data ?? { ok: true, summary: result.summary },
    ...(image ? { image } : {}),
  }
}

/** app 工具（目前是浏览器截图）回传的图片：独立预算、落盘后由主循环注入上下文。 */
async function injectAppToolImage(image: { dataUrl: string; mimeType: string; width: number; height: number; label?: string } | undefined, access: AgentImageAccess | undefined): Promise<NonNullable<BuiltinToolResult['image']> | null> {
  if (!image) return null
  if (!access) throw new AgentToolError('REJECTED', 'image injection is not available in this run')
  if (!access.supportsVision) throw new AgentToolError('REJECTED', 'the current model has no vision support; tell the user to switch models')
  const base64 = image.dataUrl.slice(image.dataUrl.indexOf(',') + 1)
  if (!base64) throw new AgentToolError('INVALID_ARGS', 'the image payload is empty')
  const buffer = Buffer.from(base64, 'base64')
  if (access.budget.screenshotCount >= MAX_BROWSER_SCREENSHOTS_PER_RUN) {
    throw new AgentToolError('REJECTED', `screenshot budget reached (${MAX_BROWSER_SCREENSHOTS_PER_RUN} per run, shared with sub-agents); describe the page with browser_snapshot instead`, {
      budget: 'screenshot',
      used: access.budget.screenshotCount,
      max: MAX_BROWSER_SCREENSHOTS_PER_RUN,
    })
  }
  if (access.budget.screenshotBytes + buffer.byteLength > MAX_BROWSER_SCREENSHOT_BYTES) {
    throw new AgentToolError('REJECTED', `screenshot size budget reached (${Math.round(MAX_BROWSER_SCREENSHOT_BYTES / (1024 * 1024))}MB per run); take fewer or smaller screenshots`, {
      budget: 'screenshot',
      usedBytes: access.budget.screenshotBytes,
    })
  }
  const sha = createHash('sha256').update(buffer).digest('hex')
  const imagePath = await access.save({ id: `shot-${sha.slice(0, 16)}`, mimeType: image.mimeType, dataUrl: image.dataUrl })
  access.budget.screenshotCount += 1
  access.budget.screenshotBytes += buffer.byteLength
  return {
    path: imagePath,
    label: image.label ?? 'page screenshot',
    mimeType: image.mimeType,
    width: image.width,
    height: image.height,
    sha256: sha,
  }
}

/** 计划工具无副作用：校验后原样回显，结构化 items 由界面渲染成清单。 */
async function updatePlanTool(args: Record<string, unknown>): Promise<BuiltinToolResult> {
  const rawItems = Array.isArray(args.items) ? args.items : null
  if (!rawItems || rawItems.length === 0) throw new AgentToolError('INVALID_ARGS', 'items is required and must not be empty')
  if (rawItems.length > 30) throw new AgentToolError('INVALID_ARGS', 'a plan supports at most 30 items')
  const items: Array<{ content: string; status: string }> = []
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') throw new AgentToolError('INVALID_ARGS', 'each plan item must be an object')
    const item = raw as Record<string, unknown>
    const content = typeof item.content === 'string' ? item.content.trim() : ''
    if (!content) throw new AgentToolError('INVALID_ARGS', 'each plan item needs non-empty content')
    const status = item.status === 'pending' || item.status === 'in_progress' || item.status === 'done' ? item.status : null
    if (!status) throw new AgentToolError('INVALID_ARGS', 'each plan item status must be pending, in_progress or done')
    items.push({ content: content.slice(0, 200), status })
  }
  const done = items.filter((item) => item.status === 'done').length
  const inProgress = items.filter((item) => item.status === 'in_progress').map((item) => item.content)
  return {
    ok: true,
    summary: `${done}/${items.length} done${inProgress.length === 1 ? ` · ${inProgress[0]}` : ''}`,
    detail: items.map((item) => `[${item.status}] ${item.content}`).join('\n'),
    data: { ok: true, plan: items },
  }
}

export async function executeLocalAgentTool(name: string, args: Record<string, unknown>, context: LocalAgentToolContext): Promise<BuiltinToolResult> {
  const spec = LOCAL_AGENT_TOOL_SPEC_BY_NAME.get(name)
  if (!spec) throw new AgentToolError('UNKNOWN_TOOL', `unknown tool: ${name}`)
  if (spec.source === 'app') return await runAppTool(name, args, context)
  if (name === 'read_image') {
    if (!context.imageAccess) throw new AgentToolError('UNKNOWN_TOOL', 'read_image is not available in this run')
    return await readImage(context.projectPath, args, {
      readableAbsolutePaths: context.readableAbsolutePaths ?? [],
      localAgentStorageDir: context.localAgentStorageDir,
      callAppTool: context.callAppTool,
      imageAccess: context.imageAccess,
    })
  }
  if (name === 'read_skill') return await readSkillTool(args, context)
  if (name === 'run_command') return await runCommandTool(args, context)
  if (name === 'ask_user') return await askUserTool(args, context)
  if (name === 'update_plan') return await updatePlanTool(args)
  if (name === 'memory_save') return await memorySaveTool(args, context)
  return await executeFileTool(name, args, {
    projectPath: context.projectPath,
    maxFileWriteBytes: context.maxFileWriteBytes,
    exclusions: context.exclusions,
    locale: context.locale,
    attachmentPaths: context.readableAbsolutePaths ?? [],
    localAgentStorageDir: context.localAgentStorageDir,
    requestFileWrite: context.requestFileWrite,
    prepareWrite: context.prepareWrite,
  })
}
