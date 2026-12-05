import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { SYSTEM_TOOL_TEST_TIMEOUT_MS, extractSystemToolVersion, getSystemToolPlatform, isSystemToolSupported, summarizeSystemToolOutput, systemToolTestMode, systemToolVersionArgs, type SystemToolId, type SystemToolTestResult } from '../../../shared/systemTools'
import { detectSystemTool, systemToolFilePathExists } from './system-tool-resolver'

/**
 * 系统工具自检：真的跑一次（一般是 `--version`）看退出码与输出，比单纯的 fs 探测更能
 * 反映「正不正常」（例如文件在、但依赖缺失导致启动失败）。会弹窗或起 GUI 的工具
 * （Windows Terminal / Docker Desktop）退化为检查可执行文件是否存在。
 *
 * 每次自检都会强制重新探测路径：用户可能刚装好工具或刚改完配置，不该命中旧缓存。
 */

const PROBE_MAX_BUFFER_BYTES = 1024 * 1024

type ProbeOutcome = {
  exitCode: number | null
  timedOut: boolean
  stdout: string
  stderr: string
  error: Error | null
}

function readExitCode(error: Error): number | null {
  const code = (error as Error & { code?: unknown }).code
  return typeof code === 'number' ? code : null
}

function runVersionProbe(command: string, args: string[]): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: SYSTEM_TOOL_TEST_TIMEOUT_MS, windowsHide: true, encoding: 'utf8', maxBuffer: PROBE_MAX_BUFFER_BYTES }, (error, stdout, stderr) => {
      resolve({
        exitCode: error ? readExitCode(error) : 0,
        timedOut: Boolean((error as (Error & { killed?: boolean }) | null)?.killed),
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
        error: error ?? null,
      })
    })
  })
}

/** existence 模式：文件存在即视为正常；POSIX 上再确认可执行位。 */
function checkExecutableExists(command: string): { ok: boolean; message: string | null } {
  try {
    if (!systemToolFilePathExists(command)) return { ok: false, message: null }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  if (process.platform === 'win32') return { ok: true, message: null }
  try {
    accessSync(command, fsConstants.X_OK)
    return { ok: true, message: null }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export async function testSystemTool(id: SystemToolId): Promise<SystemToolTestResult> {
  const platform = getSystemToolPlatform(process.platform)
  const startedAt = Date.now()
  const detection = detectSystemTool(id, { refresh: true })
  const mode = systemToolTestMode(id)
  const base: SystemToolTestResult = {
    id,
    ok: false,
    mode,
    command: detection.command,
    args: mode === 'version' ? systemToolVersionArgs(id) : [],
    exitCode: null,
    durationMs: 0,
    version: null,
    output: null,
    failure: null,
    message: null,
  }

  if (!isSystemToolSupported(id, platform)) {
    return { ...base, durationMs: Date.now() - startedAt, failure: 'unsupported' }
  }

  if (!detection.ok) {
    return { ...base, durationMs: Date.now() - startedAt, failure: 'not-found' }
  }

  if (mode === 'existence') {
    const existence = checkExecutableExists(detection.command)
    return {
      ...base,
      ok: existence.ok,
      durationMs: Date.now() - startedAt,
      failure: existence.ok ? null : 'not-found',
      message: existence.message,
    }
  }

  const outcome = await runVersionProbe(detection.command, base.args)
  const output = summarizeSystemToolOutput([outcome.stdout, outcome.stderr])
  const durationMs = Date.now() - startedAt

  if (outcome.timedOut) {
    return { ...base, durationMs, output, failure: 'timeout' }
  }

  if (outcome.error) {
    const failure = outcome.exitCode === null ? 'spawn-error' : 'exit-code'
    return { ...base, durationMs, exitCode: outcome.exitCode, output, failure, message: outcome.error.message }
  }

  return {
    ...base,
    ok: true,
    durationMs,
    exitCode: outcome.exitCode,
    output,
    version: extractSystemToolVersion(outcome.stdout) ?? extractSystemToolVersion(outcome.stderr),
  }
}
