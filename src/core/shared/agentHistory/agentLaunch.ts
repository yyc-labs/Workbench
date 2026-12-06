import { isCliTool } from '../aiRuntimeProfiles'
import type { AiRuntimeProfile, CliTool } from '../types'

/**
 * 智能体拉起模板：一个 agent 的启动方式（命令体 + 参数）收敛成一份声明，
 * 转交、需求派发、续聊三条链共用，新增一家只在这里 + provider 注册表各加一行。
 *
 * 模板只做「参数组装」，不拼 shell 字符串：最终 argv 交给 Runtime 链路以
 * shell:false 执行，会话 id 在注入前先过白名单校验。
 */

/** 提示词占位符：各家注入位置不同（位置参数或子命令参数）。 */
export const AGENT_LAUNCH_PROMPT_PLACEHOLDER = '{prompt}'
/** 会话 id 占位符：仅出现在续聊参数模板里。 */
export const AGENT_LAUNCH_SESSION_ID_PLACEHOLDER = '{sessionId}'

export interface AgentLaunchTemplate {
  /** 实际执行体：二进制名或带目录的命令。 */
  binary: string
  /** 启动参数模板，含 `{prompt}` 占位。 */
  args: string[]
  /** 免确认参数；缺省表示该 agent 没有已知的自动授权写法。 */
  autoApproveArgs?: string[]
  /** 续聊参数模板，含 `{sessionId}` 占位；缺省表示不支持一键续聊。 */
  resumeArgs?: string[]
  /** 无头（非交互）一次性调用参数模板，含 `{prompt}` 占位（stdin 模式则不含）；供 AI 提交这类「把 CLI 当推理 API」的链路使用。 */
  printArgs?: string[]
  /** 无头调用时提示词走 stdin 而不是 argv：Windows 下 npm 的 .cmd 垫片不能安全承载多行 argv。 */
  printStdin?: boolean
}

/**
 * 内置 agent 的拉起模板（`--help` 推导）；provider 工厂引用同一份，避免两处漂移。
 * 表里没有的 agent（如仅桌面端的 workbuddy）= 没有命令行入口，不进派发目录，也不参与自动拉起。
 */
export const BUILTIN_AGENT_LAUNCH_TEMPLATES: Readonly<Record<string, AgentLaunchTemplate>> = {
  claude: { binary: 'claude', args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER], autoApproveArgs: ['--dangerously-skip-permissions'], resumeArgs: ['--resume', AGENT_LAUNCH_SESSION_ID_PLACEHOLDER], printArgs: ['-p'], printStdin: true },
  codebuddy: { binary: 'codebuddy', args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER], autoApproveArgs: ['-y'], resumeArgs: ['--resume', AGENT_LAUNCH_SESSION_ID_PLACEHOLDER], printArgs: ['-p'], printStdin: true },
  codex: {
    binary: 'codex',
    args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER],
    autoApproveArgs: ['--ask-for-approval', 'never', '--sandbox', 'workspace-write'],
    resumeArgs: ['resume', AGENT_LAUNCH_SESSION_ID_PLACEHOLDER],
    printArgs: ['exec'],
    printStdin: true,
  },
  qodercli: { binary: 'qodercli', args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER], autoApproveArgs: ['--dangerously-skip-permissions'], resumeArgs: ['--resume', AGENT_LAUNCH_SESSION_ID_PLACEHOLDER], printArgs: ['-p'], printStdin: true },
  'qodercli-cn': { binary: 'qodercli-cn', args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER], autoApproveArgs: ['--dangerously-skip-permissions'], resumeArgs: ['--resume', AGENT_LAUNCH_SESSION_ID_PLACEHOLDER], printArgs: ['-p'], printStdin: true },
  grok: { binary: 'grok', args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER], autoApproveArgs: ['--always-approve'], resumeArgs: ['--resume', AGENT_LAUNCH_SESSION_ID_PLACEHOLDER], printArgs: ['-p', AGENT_LAUNCH_PROMPT_PLACEHOLDER] },
  opencode: { binary: 'opencode', args: ['run', AGENT_LAUNCH_PROMPT_PLACEHOLDER], printArgs: ['run', AGENT_LAUNCH_PROMPT_PLACEHOLDER] },
}

/** 内置拉起模板的展示顺序（表插入序），界面列 agent 时用它而不是再抄一份名单。 */
export const BUILTIN_AGENT_LAUNCH_IDS = Object.keys(BUILTIN_AGENT_LAUNCH_TEMPLATES)

/** 命中规则：整串等于表键或命令体才算内置 agent，带 flag 的长命令一律落回自定义配置档链路。 */
export function builtinAgentLaunchTemplate(agent?: string | null): AgentLaunchTemplate | undefined {
  const trimmed = agent?.trim().toLowerCase()
  if (!trimmed) return undefined
  const direct = BUILTIN_AGENT_LAUNCH_TEMPLATES[trimmed]
  if (direct) return direct
  return Object.values(BUILTIN_AGENT_LAUNCH_TEMPLATES).find((template) => template.binary === trimmed)
}

/** 续聊会话 id 必须过这道白名单才能进 argv。 */
export function isSafeAgentLaunchSessionId(sessionId: string): boolean {
  return /^[A-Za-z0-9._-]{1,128}$/.test(sessionId)
}

export interface AgentLaunchInput {
  prompt?: string
  sessionId?: string
  /** 是否注入免确认参数；模板未声明时静默忽略。 */
  autoApprove?: boolean
}

function fillPlaceholders(templateArgs: readonly string[], values: Record<string, string | undefined>): string[] {
  return templateArgs.flatMap((arg) => {
    if (arg !== AGENT_LAUNCH_PROMPT_PLACEHOLDER && arg !== AGENT_LAUNCH_SESSION_ID_PLACEHOLDER) return [arg]
    const value = values[arg]?.trim()
    // 占位符没有内容就整段丢掉，避免给 CLI 塞一个空 argv。
    return value ? [value] : []
  })
}

/** 组装最终 argv：免确认参数在最前，续聊与提示词互斥（续聊即打开既有会话）。 */
export function buildAgentLaunchArgs(template: AgentLaunchTemplate, input: AgentLaunchInput): string[] {
  const sessionId = input.sessionId && isSafeAgentLaunchSessionId(input.sessionId) ? input.sessionId : undefined
  const body = sessionId && template.resumeArgs ? fillPlaceholders(template.resumeArgs, { [AGENT_LAUNCH_SESSION_ID_PLACEHOLDER]: sessionId }) : fillPlaceholders(template.args, { [AGENT_LAUNCH_PROMPT_PLACEHOLDER]: input.prompt })
  return [...(input.autoApprove ? (template.autoApproveArgs ?? []) : []), ...body]
}

/** 模板命令体属于三家内置 CLI 时才回填 `cli`，否则省略，交给 Runtime 链路按 command 执行。 */
export function agentLaunchCli(template: AgentLaunchTemplate): CliTool | undefined {
  return isCliTool(template.binary) ? template.binary : undefined
}

export function buildAgentLaunchProfile(template: AgentLaunchTemplate, input: AgentLaunchInput, meta: { id: string; name: string }): AiRuntimeProfile {
  const cli = agentLaunchCli(template)
  return {
    id: meta.id,
    name: meta.name,
    kind: 'native',
    mode: 'inherit',
    ...(cli ? { cli } : {}),
    command: template.binary,
    args: buildAgentLaunchArgs(template, input),
    env: {},
    passProjectPath: false,
  }
}
