/** AI 提交「本地 Agent 通道」的共享纯函数：模型列表提取、参数组装、prompt 构建（不依赖 electron，main 与测试同源）。 */

import { AGENT_LAUNCH_PROMPT_PLACEHOLDER, builtinAgentLaunchTemplate } from '../agentHistory/agentLaunch'

export type AgentModelSource = 'help' | 'cache' | 'none'

const KNOWN_MODEL_SHAPE = /^[a-z0-9][a-z0-9._:/+-]{1,63}$/i
const TYPE_WORDS = new Set(['agent', 'model', 'models', 'schema', 'text', 'image', 'default', 'none', 'example', 'true', 'false', 'string', 'number', 'boolean', 'object', 'array'])

function isModelLike(word: string): boolean {
  const token = word.replace(/^['"`]|['"`],?$/g, '')
  if (!token || !KNOWN_MODEL_SHAPE.test(token)) return false
  if (!/[a-z]/i.test(token)) return false
  return !TYPE_WORDS.has(token.toLowerCase())
}

function pushModel(target: string[], value: string): void {
  const token = value.replace(/^['"`]|['"`],?$/g, '').trim()
  if (!token || !isModelLike(token)) return
  if (!target.includes(token)) target.push(token)
}

/** 从 `--help` 文本中提取 `--model` 说明段里的模型名（括号清单、逗号列表、'alias' 示例）。 */
export function extractAgentModelsFromHelp(helpText: string): string[] {
  const models: string[] = []
  const lines = helpText.replace(/\r/g, '').split('\n')

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (!/^\s*(?:-[a-z],\s*)?--model(\s|$)/i.test(line)) continue
    const block: string[] = [line]
    for (let j = i + 1; j < lines.length && j < i + 8; j += 1) {
      const next = lines[j] ?? ''
      if (/^\s*-/.test(next)) break
      block.push(next)
    }
    const text = block.join(' ')

    const parens = text.match(/currently supported:?\s*\(([^)]*)\)/i) ?? text.match(/possible values:?\s*\[([^\]]*)\]/i)
    if (parens?.[1]) {
      for (const item of parens[1].split(',')) pushModel(models, item)
    }

    const aliases = text.match(/'([a-z0-9][a-z0-9._:/+-]*)'/gi) ?? []
    for (const item of aliases) pushModel(models, item)
  }

  return models
}

/** 解析 codex 的 models_cache.json，取 slug 作为可传 `--model` 的值。 */
export function extractAgentModelsFromCodexCache(jsonText: string): string[] {
  try {
    const parsed: unknown = JSON.parse(jsonText)
    if (!parsed || typeof parsed !== 'object') return []
    const models = (parsed as { models?: unknown }).models
    if (!Array.isArray(models)) return []
    const out: string[] = []
    for (const entry of models) {
      if (!entry || typeof entry !== 'object') continue
      const slug = (entry as { slug?: unknown }).slug
      if (typeof slug === 'string') pushModel(out, slug)
    }
    return out
  } catch {
    return []
  }
}

/** 拿不到列表时的内置别名种子（按 CLI 官方文档口径，允许用户自行输入覆盖）。 */
export const AGENT_MODEL_SEEDS: Readonly<Record<string, readonly string[]>> = {
  claude: ['fable', 'opus', 'sonnet', 'haiku'],
  codebuddy: [],
  codex: [],
  qodercli: [],
  'qodercli-cn': [],
}

export function normalizeAgentKey(agent: string): string {
  const trimmed = agent.trim().toLowerCase()
  const template = builtinAgentLaunchTemplate(trimmed)
  return (template?.binary ?? trimmed).toLowerCase()
}

/** AI 提交只做文本生成，统一用 `--model`（三家内置 CLI 的 help 均确认支持该写法）。 */
export function getAgentModelFlags(): string[] {
  return ['--model']
}

/**
 * 组装一次性的无头调用：把 CLI 当成推理 API，只给提示词、只取输出。
 * 优先使用模板的 printArgs（claude/codebuddy/qodercli 为 `-p`，codex 为 `exec`，opencode 为 `run`，grok 为 `-p <prompt>`）。
 * claude 系与 codex 的提示词走 stdin：Windows 下 npm 的 .cmd 垫片承载多行 argv 会被截断。
 * 未知自定义命令按「prompt 尾参」直传，由用户自己保证是无头可执行形状。
 */
export function buildAgentCommitLaunchInput(agent: string, prompt: string, model?: string): { command: string; args: string[]; stdin?: string } {
  const template = builtinAgentLaunchTemplate(agent)
  const command = template?.binary ?? agent.trim()
  const args: string[] = []
  const trimmedModel = model?.trim()
  if (trimmedModel) args.push(...getAgentModelFlags(), trimmedModel)
  if (template) {
    const body = template.printArgs ?? template.args
    args.push(...body.map((arg) => (arg === AGENT_LAUNCH_PROMPT_PLACEHOLDER ? prompt : arg)))
  } else {
    args.push(prompt)
  }
  if (template?.printStdin) return { command, args, stdin: prompt }
  return { command, args }
}

function quoteBashSingle(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** WSL 仓库：agent 二进制在 distro 内按 PATH 解析执行，argv 以 bash 单引号安全拼接。 */
export function buildWslAgentCommitArgs(distro: string, repoRootWslPath: string, command: string, args: string[]): string[] {
  const inner = ['set -euo pipefail', `cd ${quoteBashSingle(repoRootWslPath)} &&`, 'command -v', quoteBashSingle(command), '>/dev/null', '&&', 'exec', quoteBashSingle(command), ...args.map(quoteBashSingle)].join(' ')
  return ['-d', distro, '--', 'bash', '-lc', inner]
}

export interface AgentCommitMessageCandidate {
  title: string
  bullets: string[]
}

function isConventionalSubject(line: string): boolean {
  return /^[a-z][a-z0-9-]*(!)?:\s+\S/.test(line) && line.length <= 120
}

function cleanFence(line: string): string {
  return line.replace(/^[`*>\s#-]+/, '').trim()
}

/**
 * agent 自由文本 → 提交信息候选：优先带 `commit message:` 标记的块；
 * 否则找第一个 conventional 形状的行作标题，其后连续的 `- ` 行作要点。
 */
export function parseAgentCommitMessage(stdout: string): AgentCommitMessageCandidate | null {
  const lines = stdout
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  for (let i = 0; i < lines.length; i += 1) {
    const marker = lines[i]?.match(/^[-*\s>*#`]*commit message:\s*(.*)$/i)
    if (!marker) continue
    const inline = cleanFence(marker[1] ?? '')
    const title = inline || cleanFence(lines[i + 1] ?? '')
    if (!title) continue
    const bullets = collectBullets(lines, inline ? i + 1 : i + 2)
    return { title, bullets }
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = cleanFence(lines[i] ?? '')
    if (!isConventionalSubject(line)) continue
    return { title: line, bullets: collectBullets(lines, i + 1) }
  }

  // 模型不按文本格式、直接回 {"type","subject","bullets"} 时也照收。
  const normalized = normalizeCommitMessageInput(stdout)
  if (normalized && normalized !== stdout.trim()) {
    const normLines = normalized
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const titleLine = normLines.find((line) => !line.startsWith('- '))
    if (titleLine && isConventionalSubject(cleanFence(titleLine))) {
      return { title: cleanFence(titleLine), bullets: normLines.filter((line) => line.startsWith('- ')) }
    }
  }

  return null
}

function collectBullets(lines: string[], from: number): string[] {
  const bullets: string[] = []
  for (let i = from; i < lines.length; i += 1) {
    const raw = lines[i] ?? ''
    if (/^```/.test(raw)) continue
    const bullet = raw.match(/^[-*]\s+(\S.*)$/)
    if (bullet?.[1]) {
      const content = cleanFence(bullet[1])
      // `- feat: xxx` 是 markdown 里加粗的标题行，不是要点。
      if (isConventionalSubject(content)) continue
      bullets.push(`- ${content}`)
      continue
    }
    break
  }
  return bullets
}

export type AgentCommitPromptInput = {
  repoRoot: string
  branch?: string
  statText: string
  files: string[]
  maxBullets: number
  language?: 'zh-CN' | 'en'
}

/** 要求 agent 只输出提交信息文本（git 操作由本应用执行），格式与 rescue 解析协议一致。 */
export function buildAgentCommitPrompt(input: AgentCommitPromptInput): string {
  const files = input.files.slice(0, 200)
  const language = input.language === 'en' ? 'in English' : 'in Chinese'
  return [
    'You are a git commit message generator. Do not run any git command and do not modify any file.',
    `Repository: ${input.repoRoot}${input.branch ? ` (branch ${input.branch})` : ''}. Staged changes summary:`,
    input.statText.trim() || '(see file list)',
    `Changed files (${files.length}):\n${files.join('\n')}`,
    '',
    'Write ONE conventional commit message for the staged changes:',
    '- Line 1: `<type>: <subject>` (type in feat|fix|docs|refactor|test|chore|perf|style|build|ci), imperative mood, max 72 chars.',
    `- Up to ${input.maxBullets} body lines, each starting with "- ", ${language}, describing what changed.`,
    '- Output ONLY the message lines, no code fences, no explanations, no markdown headings.',
  ].join('\n')
}

/** 网页渲染常把空格/引号转成 HTML 实体（&#x20; 等），JSON 分支解析前先还原。 */
function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0?39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

function tryParseJsonObject(text: string): unknown | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * 网页模型按 buildScriptCommitPrompt 返回的 JSON（可能被 ``` 围栏包裹）转成常规提交信息文本：
 * `type: subject` + `- bullet` 行。非 JSON、缺 subject 或解析失败时原样返回，不破坏手写文本。
 */
export function normalizeCommitMessageInput(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith('{') && !text.startsWith('```')) return raw
  const unfenced = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```?$/, '')
    .trim()
  if (!unfenced.startsWith('{')) return raw

  // 网页复制的 markdown 渲染文本常带行尾硬换行反斜杠（\ + 换行），先剥离再解析。
  const withoutHardBreaks = unfenced.replace(/\\(?=[\r\n])/g, '')
  const parsed = tryParseJsonObject(unfenced) ?? tryParseJsonObject(withoutHardBreaks) ?? (/&(#\w+;|[a-z]+;)/i.test(withoutHardBreaks) ? tryParseJsonObject(decodeHtmlEntities(withoutHardBreaks)) : undefined)
  if (!parsed) return raw

  const obj = parsed as Record<string, unknown>
  const readString = (...keys: string[]): string => {
    for (const key of keys) {
      const value = obj[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return ''
  }
  const readList = (...keys: string[]): string[] => {
    for (const key of keys) {
      const value = obj[key]
      if (!Array.isArray(value)) continue
      return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => `- ${item.trim().replace(/^[-*]\s+/, '')}`)
    }
    return []
  }

  const type = readString('type')
  const subject = readString('subject', 'title', 'message')
  if (!subject) return raw
  const bullets = readList('bullets', 'body', 'description')
  return [type ? `${type}: ${subject}` : subject, ...bullets].join('\n')
}

export interface ScriptCommitPromptInput {
  filesText: string
  statText: string
  patchText: string
  maxBullets: number
}

/** 脚本通道（auto_commit.ps1 New-AiPrompt）同款提示词的纯文本预览：复制后可直接喂网页版模型。 */
export function buildScriptCommitPrompt(input: ScriptCommitPromptInput): string {
  const bulletLimit = Math.max(1, Math.min(20, Math.trunc(input.maxBullets) || 8))
  return [
    'Generate a Chinese git commit suggestion from staged changes.',
    'Return JSON only with shape:',
    `{"type":"fix|feat|style|chore|refactor|docs|debug","subject":"<=40 chars","bullets":["0-${bulletLimit} items, each <=50 chars"]}`,
    '',
    'Rules:',
    '1) JSON only, no markdown.',
    '2) subject and bullets MUST be Simplified Chinese.',
    '3) subject MUST describe the most important concrete change, not file count or generic wording.',
    '4) Do not use generic subjects like "更新代码改动", "提交当前改动", "更新文件变更".',
    '5) Prefer deriving subject from the strongest summary bullet when appropriate.',
    `6) bullets can be [] and should adapt to change scope (0-${bulletLimit} items).`,
    '',
    'Files:',
    input.filesText.trim(),
    '',
    'Stats:',
    input.statText.trim(),
    '',
    'Patch:',
    input.patchText.trim(),
  ].join('\n')
}
