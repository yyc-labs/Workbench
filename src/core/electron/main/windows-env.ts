import { exec } from 'child_process'
import type { ClaudeBashrcConfig } from '../../shared/types'

const FIELD_TO_ENV: Record<keyof ClaudeBashrcConfig, string> = {
  anthropicBaseUrl: 'ANTHROPIC_BASE_URL',
  anthropicAuthToken: 'ANTHROPIC_AUTH_TOKEN',
  anthropicModel: 'ANTHROPIC_MODEL',
  anthropicDefaultOpusModel: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  anthropicDefaultSonnetModel: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  anthropicDefaultHaikuModel: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  claudeCodeSubagentModel: 'CLAUDE_CODE_SUBAGENT_MODEL',
}

/**
 * Every env var name this module has ever managed (past + present).
 * Used to clean up orphaned entries when fields are removed from
 * ClaudeBashrcConfig — without this list, old vars linger in the
 * Windows registry forever.
 */
const ALL_KNOWN_ENV_NAMES: ReadonlySet<string> = new Set([
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  // Previously managed — kept here so orphaned registry entries
  // from older versions are cleaned up on next save.
  'CLAUDE_CODE_EFFORT_LEVEL',
])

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
  const managedNames = new Set(Object.values(FIELD_TO_ENV))
  const lines: string[] = []

  // Set currently-managed vars.
  for (const [field, envName] of Object.entries(FIELD_TO_ENV) as Array<[keyof ClaudeBashrcConfig, string]>) {
    const value = psEscape(config[field] ?? '')
    lines.push(`[System.Environment]::SetEnvironmentVariable('${envName}', '${value}', 'User')`)
  }

  // Delete orphaned env vars that this module once managed but are no
  // longer part of ClaudeBashrcConfig.
  for (const envName of ALL_KNOWN_ENV_NAMES) {
    if (!managedNames.has(envName)) {
      lines.push(`[System.Environment]::SetEnvironmentVariable('${envName}', $null, 'User')`)
    }
  }

  // Broadcast WM_SETTINGCHANGE without Add-Type C# compilation overhead
  lines.push(`Start-Process 'rundll32.exe' -ArgumentList 'user32.dll,UpdatePerUserSystemParameters' -Wait -WindowStyle Hidden`)

  return lines.join('\n')
}

export function applyWindowsUserEnvToCurrentProcess(config: ClaudeBashrcConfig): ClaudeBashrcConfig {
  const applied: ClaudeBashrcConfig = { ...config }
  const managedNames = new Set(Object.values(FIELD_TO_ENV))

  for (const [field, envName] of Object.entries(FIELD_TO_ENV) as Array<[keyof ClaudeBashrcConfig, string]>) {
    const value = config[field] ?? ''
    process.env[envName] = value
    applied[field] = value
  }

  // Remove orphaned env vars that this module once managed but are no
  // longer part of ClaudeBashrcConfig — prevents stale values from
  // leaking into child processes spawned with process.env.
  for (const envName of ALL_KNOWN_ENV_NAMES) {
    if (!managedNames.has(envName)) {
      delete process.env[envName]
    }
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
