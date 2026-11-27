import type { AiRuntimeProfile } from '../types'

/**
 * 派发 provider 固定目录：各家 CLI 的拉起方式从 `--help` 推导（交互 TUI + 免确认 flag），
 * 派发时按 id 命中模板，不再把用户手填的整条命令当拉起方式。id 与二进制名一致，
 * 老配置里存的默认值（如 'codebuddy'）可直接命中。
 */
export type RequirementDispatchProviderId = 'claude' | 'codebuddy' | 'codex' | 'qodercli' | 'qodercli-cn' | 'grok' | 'opencode'

export type RequirementDispatchProvider = {
  id: RequirementDispatchProviderId
  /** 探测可用性与命令主体用的二进制名。 */
  binary: string
  /** 固定派发参数；`{prompt}` 为提示词占位，注入位置各家不同（位置参数或子命令参数）。 */
  args: string[]
}

export const REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER = '{prompt}'

export const REQUIREMENT_DISPATCH_PROVIDERS: readonly RequirementDispatchProvider[] = [
  { id: 'claude', binary: 'claude', args: ['--dangerously-skip-permissions', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
  { id: 'codebuddy', binary: 'codebuddy', args: ['-y', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
  { id: 'codex', binary: 'codex', args: ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
  { id: 'qodercli', binary: 'qodercli', args: ['--dangerously-skip-permissions', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
  { id: 'qodercli-cn', binary: 'qodercli-cn', args: ['--dangerously-skip-permissions', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
  { id: 'grok', binary: 'grok', args: ['--always-approve', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
  { id: 'opencode', binary: 'opencode', args: ['run', REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER] },
]

/** 命中规则：整串等于 id/二进制名才算 provider；带 flag 的长命令一律落回自定义配置档链路。 */
export function resolveRequirementDispatchProvider(agent?: string | null): RequirementDispatchProvider | null {
  const trimmed = agent?.trim().toLowerCase()
  if (!trimmed) return null
  return REQUIREMENT_DISPATCH_PROVIDERS.find((provider) => provider.id === trimmed || provider.binary === trimmed) ?? null
}

/** 按 provider 模板生成一次性派发配置档；提示词填进占位符，其余参数原样。 */
export function buildRequirementDispatchProfile(provider: RequirementDispatchProvider, prompt: string): AiRuntimeProfile {
  return {
    id: `requirement-dispatch-${provider.id}`,
    name: provider.id,
    kind: 'native',
    mode: 'inherit',
    command: provider.binary,
    args: provider.args.map((arg) => (arg === REQUIREMENT_DISPATCH_PROMPT_PLACEHOLDER ? prompt : arg)),
    env: {},
    passProjectPath: false,
  }
}
