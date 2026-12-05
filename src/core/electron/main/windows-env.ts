import { exec } from 'child_process'
import type { ClaudeBashrcConfig } from '../../shared/types'

/**
 * 本模块只应该改 FIELD_TO_ENV 里的变量。
 * 历史版本的 ALL_KNOWN_ENV_NAMES 会把「曾经托管过」的变量无条件从 HKCU\Environment
 * 删掉（SetEnvironmentVariable(name, $null, 'User')），但注册表里无法区分「应用写的」
 * 和「用户自己设的」——CLAUDE_CODE_EFFORT_LEVEL 就是这样被静默抹掉的。
 * 宁可留下一个陈旧变量，也不要删掉用户自己的配置。
 */
const FIELD_TO_ENV: Record<keyof ClaudeBashrcConfig, string> = {
  anthropicBaseUrl: 'ANTHROPIC_BASE_URL',
  anthropicAuthToken: 'ANTHROPIC_AUTH_TOKEN',
  anthropicModel: 'ANTHROPIC_MODEL',
  anthropicDefaultOpusModel: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  anthropicDefaultSonnetModel: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  anthropicDefaultHaikuModel: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  claudeCodeSubagentModel: 'CLAUDE_CODE_SUBAGENT_MODEL',
}

function psEscape(value: string): string {
  return value.replace(/'/g, "''")
}

function runPowershellScript<T>(script: string, parse: (stdout: string) => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = exec(
      'powershell.exe -NonInteractive -NoProfile -',
      {
        timeout: 15000,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          reject(error)
          return
        }
        resolve(parse(stdout))
      },
    )
    child.stdin?.write(script)
    child.stdin?.end()
  })
}

function buildSetScript(config: ClaudeBashrcConfig): string {
  const lines: string[] = []

  // 只写当前托管的变量；不再清理「曾经托管过」的变量（归属无法证明，删错就是丢用户配置）。
  for (const [field, envName] of Object.entries(FIELD_TO_ENV) as Array<[keyof ClaudeBashrcConfig, string]>) {
    const value = psEscape(config[field] ?? '')
    lines.push(`[System.Environment]::SetEnvironmentVariable('${envName}', '${value}', 'User')`)
  }

  // Broadcast WM_SETTINGCHANGE without Add-Type C# compilation overhead
  lines.push(`Start-Process 'rundll32.exe' -ArgumentList 'user32.dll,UpdatePerUserSystemParameters' -Wait -WindowStyle Hidden`)

  return lines.join('\n')
}

export function applyWindowsUserEnvToCurrentProcess(config: ClaudeBashrcConfig): ClaudeBashrcConfig {
  const applied: ClaudeBashrcConfig = { ...config }

  for (const [field, envName] of Object.entries(FIELD_TO_ENV) as Array<[keyof ClaudeBashrcConfig, string]>) {
    const value = config[field] ?? ''
    process.env[envName] = value
    applied[field] = value
  }

  return applied
}

export function writeWindowsUserEnv(config: ClaudeBashrcConfig): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve()

  const script = buildSetScript(config)

  return runPowershellScript(script, () => undefined)
}

export function readWindowsUserEnvVar(envName: string): Promise<string> {
  if (process.platform !== 'win32') return Promise.resolve('')

  const escapedName = psEscape(envName)
  const script = `Write-Output ([System.Environment]::GetEnvironmentVariable('${escapedName}', 'User'))`
  return runPowershellScript(script, (stdout) => stdout.trim())
}

export async function writeWindowsUserEnvVar(envName: string, value: string): Promise<void> {
  if (process.platform !== 'win32') return

  const escapedName = psEscape(envName)
  const escapedValue = psEscape(value)
  const script = [`[System.Environment]::SetEnvironmentVariable('${escapedName}', '${escapedValue}', 'User')`, `Start-Process 'rundll32.exe' -ArgumentList 'user32.dll,UpdatePerUserSystemParameters' -Wait -WindowStyle Hidden`].join('\n')

  await runPowershellScript(script, () => undefined)
  process.env[envName] = value
}

/** 幂等合并：目录已在 PATH 列表中（大小写/尾斜杠不敏感）则原样返回，否则追加。 */
export function appendUniquePathEntry(existing: string, dirPath: string): string | null {
  const normalized = dirPath.replace(/[\\/]+$/, '')
  if (!normalized) return null
  const entries = existing.split(';').filter((entry) => entry.trim() !== '')
  const hit = entries.some((entry) => entry.replace(/[\\/]+$/, '').toLowerCase() === normalized.toLowerCase())
  return hit ? null : [...entries, normalized].join(';')
}
