import { spawn } from 'node:child_process'
import { getAiRuntimeProfileCommand } from '../../../shared/aiRuntimeProfiles'
import { buildRequirementMetaPrompt, heuristicsRequirementMeta, parseRequirementMetaOutput, toRequirementMeta } from '../../../shared/requirement/requirementMeta'
import { pickRequirementAgentProfile, resolveRequirementModelCredentials } from '../../../shared/requirement/requirementSources'
import type { AiRuntimeProfile, AppConfig } from '../../../shared/types'
import type { RequirementGeneratedMeta, RequirementGenerateMetaRequest, RequirementGenerateMetaResult } from '../../../shared/types/requirement'

const MODEL_TIMEOUT_MS = 45_000
const CLI_TIMEOUT_MS = 120_000
const OUTPUT_PREVIEW_LIMIT = 8_000

type CompleteResult = { text?: string; error?: string }

/** requestId → abort 句柄：取消发送时掐掉 fetch 或 kill agent 子进程。 */
const inflightGenerations = new Map<string, AbortController>()

export function cancelRequirementGenerate(requestId: string): boolean {
  const controller = inflightGenerations.get(requestId)
  if (!controller) return false
  controller.abort()
  inflightGenerations.delete(requestId)
  return true
}

function okResult(meta: RequirementGeneratedMeta, source: RequirementGenerateMetaResult['source'], startedAt: number): RequirementGenerateMetaResult {
  return { ok: true, meta, error: null, fallback: null, raw: null, source, durationMs: Date.now() - startedAt }
}

function failResult(error: string, source: RequirementGenerateMetaResult['source'], startedAt: number, description: string, raw: string | null = null): RequirementGenerateMetaResult {
  return { ok: false, meta: null, error, fallback: heuristicsRequirementMeta(description), raw: raw ? raw.slice(0, OUTPUT_PREVIEW_LIMIT) : null, source, durationMs: Date.now() - startedAt }
}

/** aiCommit 的 baseUrl 既可能是 OpenAI 兼容网关，也可能是 Anthropic 端点，按 URL 猜协议。 */
function resolveModelProtocol(baseUrl: string): 'openai_chat' | 'anthropic_messages' {
  return /anthropic|\/v1\/messages$/i.test(baseUrl) ? 'anthropic_messages' : 'openai_chat'
}

function completeWithModel(config: AppConfig, prompt: string, cancelSignal: AbortSignal): Promise<CompleteResult> {
  const { apiKey, baseUrl, configured, model } = resolveRequirementModelCredentials(config.aiCommit)
  if (!configured) {
    return Promise.resolve({ error: '模型通道未配置：请在「AI 提交」设置里填写 Base URL 与模型名。' })
  }

  const protocol = resolveModelProtocol(baseUrl)
  const endpoint = protocol === 'anthropic_messages' ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (protocol === 'anthropic_messages') {
    headers['anthropic-version'] = '2023-06-01'
    if (apiKey) headers['x-api-key'] = apiKey
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`
  }
  const payload = protocol === 'anthropic_messages' ? { model, max_tokens: 512, messages: [{ role: 'user', content: prompt }] } : { model, max_tokens: 512, stream: false, messages: [{ role: 'user', content: prompt }] }
  const controller = new AbortController()
  const abortForCancel = () => controller.abort()
  if (cancelSignal.aborted) controller.abort()
  else cancelSignal.addEventListener('abort', abortForCancel, { once: true })
  const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS)

  return (async (): Promise<CompleteResult> => {
    try {
      const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal })
      const raw = await response.text()
      if (!response.ok) {
        return { error: `模型返回 ${response.status}：${raw.slice(0, 200)}` }
      }
      let body: unknown = raw
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        return { text: raw }
      }
      const value = (body ?? {}) as Record<string, unknown>
      const chatContent = (value.choices as Array<{ message?: { content?: unknown } }> | undefined)?.[0]?.message?.content
      const messageContent = (value.content as Array<{ text?: unknown }> | undefined)?.[0]?.text
      const text = typeof chatContent === 'string' ? chatContent : typeof messageContent === 'string' ? messageContent : raw
      return { text }
    } catch (error) {
      const message = cancelSignal.aborted ? '已取消生成。' : error instanceof Error && error.name === 'AbortError' ? `模型请求超时（${MODEL_TIMEOUT_MS / 1000}s）。` : error instanceof Error ? error.message : String(error)
      return { error: message }
    } finally {
      clearTimeout(timer)
      cancelSignal.removeEventListener('abort', abortForCancel)
    }
  })()
}

function cliArgs(profile: AiRuntimeProfile, command: string): string[] {
  const extra = Array.isArray(profile.args) ? profile.args.filter((arg) => typeof arg === 'string' && arg.trim()) : []
  if (extra.length > 0) return extra
  const cli = (profile.cli || command).trim().toLowerCase()
  // codex 的一次性执行入口是子命令，其余 agent 产品用 -p 读 stdin 打印结果。
  if (cli.includes('codex')) return ['exec', '-']
  return ['-p']
}

/** 提示词只走 stdin，避免用户正文拼进命令行（shell:true 下不转义）。 */
function completeWithCli(projectPath: string, profile: AiRuntimeProfile, prompt: string, cancelSignal: AbortSignal): Promise<CompleteResult> {
  const command = getAiRuntimeProfileCommand(profile)
  if (!command) return Promise.resolve({ error: '本机 Agent 通道未配置可执行命令。' })
  const args = cliArgs(profile, command)

  return new Promise<CompleteResult>((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let cancelled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn([command, ...args].join(' '), {
        cwd: projectPath,
        shell: true,
        windowsHide: true,
        env: { ...process.env, ...(profile.env ?? {}) },
      })
    } catch (error) {
      resolve({ error: error instanceof Error ? error.message : String(error) })
      return
    }

    const killChild = () => {
      try {
        child.kill('SIGTERM')
      } catch {
        /* already exited */
      }
    }
    const abortForCancel = () => {
      cancelled = true
      killChild()
    }
    if (cancelSignal.aborted) abortForCancel()
    else cancelSignal.addEventListener('abort', abortForCancel, { once: true })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      killChild()
      resolve({ error: `Agent 执行超时（${CLI_TIMEOUT_MS / 1000}s）。` })
    }, CLI_TIMEOUT_MS)

    const finish = (result: CompleteResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cancelSignal.removeEventListener('abort', abortForCancel)
      resolve(cancelled ? { error: '已取消生成。' } : result)
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > OUTPUT_PREVIEW_LIMIT) stdout = stdout.slice(0, OUTPUT_PREVIEW_LIMIT)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 1_000) stderr = stderr.slice(0, 1_000)
    })
    child.on('error', (error) => finish({ error: error.message }))
    child.on('close', (code) => {
      const text = stdout.trim()
      if (!text) {
        finish({ error: `${command} 没有输出内容${stderr ? `：${stderr.trim().slice(0, 200)}` : ''}（退出码 ${code ?? '未知'}）。` })
        return
      }
      finish({ text })
    })

    child.stdin?.on('error', () => {
      /* agent 可能不读 stdin，交给 close/timeout 判定 */
    })
    child.stdin?.write(prompt)
    child.stdin?.end()
  })
}

export interface GenerateRequirementMetaDependencies {
  loadConfig: () => AppConfig
  getProjectPathById: (projectId: string) => string | null
}

export async function generateRequirementMeta(deps: GenerateRequirementMetaDependencies, request: RequirementGenerateMetaRequest): Promise<RequirementGenerateMetaResult> {
  const startedAt = Date.now()
  const description = request.description.trim()
  if (!description) {
    return failResult('描述为空，无法生成标题。', request.source, startedAt, '')
  }

  if (request.source === 'none') {
    // 手动通道：不调模型，直接用文本规则猜一份预填值，字段由用户在生成结果区改。
    return okResult(heuristicsRequirementMeta(description), 'none', startedAt)
  }

  const prompt = buildRequirementMetaPrompt(description)
  const projectPath = deps.getProjectPathById(request.projectId)
  const config = deps.loadConfig()

  const controller = new AbortController()
  const requestId = request.requestId?.trim()
  if (requestId) inflightGenerations.set(requestId, controller)

  let completion: CompleteResult
  try {
    if (request.source === 'cli') {
      if (!projectPath) return failResult('项目路径不存在，无法调用本机 Agent。', request.source, startedAt, description)
      const profile = pickRequirementAgentProfile(config.aiRuntimeProfiles, request.agent)
      if (!profile) return failResult('未找到可用的本机 Agent 配置。', request.source, startedAt, description)
      completion = await completeWithCli(projectPath, profile, prompt, controller.signal)
    } else {
      completion = await completeWithModel(config, prompt, controller.signal)
    }
  } finally {
    if (requestId) inflightGenerations.delete(requestId)
  }

  if (completion.error || !completion.text) {
    return failResult(completion.error ?? '生成通道没有返回内容。', request.source, startedAt, description)
  }

  const parsed = parseRequirementMetaOutput(completion.text)
  const meta = parsed ? toRequirementMeta(parsed) : null
  if (!meta) {
    return failResult('生成结果无法解析为标题信息。', request.source, startedAt, description, completion.text)
  }
  return okResult(meta, request.source, startedAt)
}
