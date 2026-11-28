import { createHash } from 'crypto'
import { basename } from 'path'
import type { AiRuntimeProfile, CliTool } from '../../../shared/types'
import { getAiRuntimeProfileCli, getAiRuntimeProfileCliName, getAiRuntimeProfileCommand, isDefaultAiRuntimeCliProfile, slugAiRuntimeProfileName } from '../../../shared/aiRuntimeProfiles'

export function quoteBashSingle(input: string): string {
  return input.replace(/'/g, "'\\''")
}

export function quoteShellArg(input: string): string {
  return `'${quoteBashSingle(input)}'`
}

// cmd.exe 语义：空白/特殊字符才引号，双引号包裹（cmd 把整段交给程序按 argv 重解析）。
export function quoteWindowsShellArg(input: string): string {
  if (!/[\s"'`&|<>^]/.test(input)) return input
  return `"${input.replace(/"/g, '\\"')}"`
}

// 命令串是交给 pwsh -Command 解析的：PS 不认 `\"` 转义，双引号串会被内容里的引号提前闭合，
// 裸 token（如 [x](y)）再被当成类型字面量报 ParserError。PS 单引号串内全为字面量，`'` 双写即可，且必须始终加引号。
export function quotePowerShellShellArg(input: string): string {
  return `'${input.replace(/'/g, "''")}'`
}

function normalizeProfileArgs(profile?: AiRuntimeProfile | null): string[] {
  return (profile?.args ?? []).map((item) => item.trim()).filter(Boolean)
}

export function buildProfileCommandLine(profile: AiRuntimeProfile | undefined, fallbackCli: CliTool, resolvedProjectPath?: string, quoteArg: (input: string) => string = quoteShellArg): string {
  const command = getAiRuntimeProfileCommand(profile, fallbackCli)
  const args = normalizeProfileArgs(profile)
  if (profile?.kind === 'custom' && profile.passProjectPath && resolvedProjectPath) {
    args.push(resolvedProjectPath)
  }
  if (args.length === 0) return command
  return [command, ...args.map(quoteArg)].join(' ')
}

export function buildRuntimeProfileEnv(input: { profile?: AiRuntimeProfile; fallbackCli: CliTool; projectPath: string; resolvedProjectPath: string; sessionName: string; commandLine: string }): Record<string, string> {
  const profile = input.profile
  const cli = getAiRuntimeProfileCli(profile, input.fallbackCli)
  // AI_CLI 报实际拉起的可执行名（与 AI_RUNTIME_COMMAND 同源），非三家内置 CLI 时不再被归一成 claude。
  const cliName = getAiRuntimeProfileCliName(profile, cli)
  return {
    ...(profile?.env ?? {}),
    AI_CLI: cliName,
    AI_RUNTIME_CLI: cliName,
    YYC_AI_RUNTIME_CLI: cliName,
    AI_RUNTIME_PROFILE_ID: profile?.id ?? `legacy-${cli}`,
    YYC_AI_RUNTIME_PROFILE_ID: profile?.id ?? `legacy-${cli}`,
    AI_RUNTIME_PROFILE_NAME: profile?.name ?? cli,
    YYC_AI_RUNTIME_PROFILE_NAME: profile?.name ?? cli,
    AI_RUNTIME_PROFILE_KIND: profile?.kind ?? 'native',
    YYC_AI_RUNTIME_PROFILE_KIND: profile?.kind ?? 'native',
    AI_RUNTIME_COMMAND: input.commandLine,
    YYC_AI_RUNTIME_COMMAND: input.commandLine,
    AI_RUNTIME_PROJECT_PATH: input.resolvedProjectPath,
    YYC_AI_RUNTIME_PROJECT_PATH: input.resolvedProjectPath,
    AI_RUNTIME_HOST_PROJECT_PATH: input.projectPath,
    YYC_AI_RUNTIME_HOST_PROJECT_PATH: input.projectPath,
    AI_RUNTIME_SESSION_NAME: input.sessionName,
    YYC_AI_RUNTIME_SESSION_NAME: input.sessionName,
  }
}

export function buildEnvPrefix(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${quoteShellArg(value)}`)
    .join(' ')
}

export function buildProfileAwareSessionName(projectPath: string, profile: AiRuntimeProfile | undefined, fallbackCli: CliTool, legacyBuilder: (projectPath: string, cli?: CliTool) => string, hashPath: string = projectPath): string {
  const cli = getAiRuntimeProfileCli(profile, fallbackCli)
  if (!profile || isDefaultAiRuntimeCliProfile(profile)) {
    return legacyBuilder(projectPath, cli)
  }

  const profileSlug = slugAiRuntimeProfileName(profile.name || profile.id)
  const hash = createHash('md5').update(`${profile.id}:${hashPath}`).digest('hex').slice(0, 6)
  return `${basename(projectPath)}-${profileSlug}-${hash}`
}
