import childProcess from 'child_process'
import fs from 'fs'

/**
 * 临时诊断（用完即删）：WB_WSL_TRACE=1 时给 child_process 与 fs 打探针，
 * 凡是「会拉起 WSL」的调用（wsl.exe -d / --cd 执行、\\wsl.localhost UNC 触碰）打印调用栈。
 * 用法：npm run dev:watch 前 set WB_WSL_TRACE=1，看终端里 [wsl-wake-trace] 的调用方。
 */
const UNC_PATTERN = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]/i
const SAFE_WSL_ARGS = new Set(['--status', '-l', '--list', '--running', '--all', '-v', '--verbose', '-s'])

function isWakeSpawn(command: string, args: readonly string[]): boolean {
  const normalized = String(command).toLowerCase()
  if (!/(^|[\\/])wsl(\.exe)?$/.test(normalized)) return false
  return args.some((arg) => {
    const value = String(arg)
    return value === '-d' || value === '--cd' || value.startsWith('--user') || (!value.startsWith('-') && !SAFE_WSL_ARGS.has(value))
  })
}

function describe(command: string, args: readonly string[]): string {
  return `${command} ${args.join(' ')}`.trim()
}

let printing = false
function report(label: string, detail: string): void {
  if (printing) return
  printing = true
  try {
    console.warn(`\n[wsl-wake-trace] ${label}: ${detail}`)
    console.warn(new Error('[wsl-wake-trace] caller stack').stack)
  } finally {
    printing = false
  }
}

function argPathCandidates(args: readonly unknown[]): string[] {
  return args.filter((arg): arg is string => typeof arg === 'string' && UNC_PATTERN.test(arg))
}

function patchFs(): void {
  for (const name of ['readFileSync', 'writeFileSync', 'appendFileSync', 'existsSync', 'statSync', 'lstatSync', 'readdirSync', 'mkdirSync', 'watch', 'watchFile', 'accessSync', 'openSync', 'unlinkSync', 'readFile', 'stat', 'readdir'] as const) {
    const original = fs[name] as unknown as ((...args: unknown[]) => unknown) | undefined
    if (typeof original !== 'function') continue
    const wrapped = function (this: unknown, ...args: unknown[]) {
      const hits = argPathCandidates(args)
      if (hits.length > 0) report(`fs.${name}`, String(args[0]))
      return original.apply(this, args)
    } as unknown as typeof original
    Object.defineProperty(fs, name, { value: wrapped, writable: true, configurable: true })
  }
}

function patchChildProcess(): void {
  for (const name of ['spawn', 'execSync', 'spawnSync', 'exec', 'execFile', 'spawnSync'] as const) {
    const original = childProcess[name] as unknown as ((...args: unknown[]) => unknown) | undefined
    if (typeof original !== 'function') continue
    const wrapped = function (this: unknown, ...args: unknown[]) {
      const command = String(args[0] ?? '')
      const callArgs = (Array.isArray(args[1]) ? args[1] : []) as string[]
      if (isWakeSpawn(command, callArgs)) report(`child_process.${name}`, describe(command, callArgs))
      const cwd = (args[2] as { cwd?: string } | undefined)?.cwd ?? ''
      if (argPathCandidates(args).length > 0 || UNC_PATTERN.test(String(cwd))) report(`child_process.${name} (unc)`, `${describe(command, callArgs)} cwd=${cwd}`)
      return original.apply(this, args)
    } as unknown as typeof original
    Object.defineProperty(childProcess, name, { value: wrapped, writable: true, configurable: true })
  }
}

export function installWslWakeTrace(): void {
  if (process.env.WB_WSL_TRACE !== '1') return
  if (process.platform !== 'win32') return
  patchChildProcess()
  patchFs()
  console.warn('[wsl-wake-trace] probes installed (WB_WSL_TRACE=1)')
}
