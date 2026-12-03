import { spawn } from 'node:child_process'
import type { EnvironmentAdapter, FsBridge, RunOptions, RunResult } from './environment'
import { EnvironmentError } from './environment'

/**
 * WSL 环境实现（docs/todo/22 §4.2）：
 * - 命令与参数分离传递（`wsl.exe -d X -e <program> <arg…>` 直接 exec，不经 shell 解释）；
 * - 文件内容一律经 stdin 流入；
 * - 仅 which/homeDir 这类零用户输入的只读探测允许 bash -lc 固定片段；
 * - 路径转换规则自 wsl-bridge 下沉为单源纯函数，禁止手拼 /mnt/。
 */

/** Convert Windows path to WSL path. C:\Users\me\proj → /mnt/c/Users/me/proj */
export function toWslPath(windowsPath: string): string {
  const normalized = windowsPath.replace(/\\/g, '/')
  const uncWsl = normalized.match(/^\/\/(?:wsl\.localhost|wsl\$)\/[^/]+\/?(.*)$/i)
  if (uncWsl) {
    const rest = uncWsl[1] ?? ''
    return rest ? `/${rest.replace(/^\/+/, '')}` : '/'
  }
  const drive = normalized.match(/^([A-Za-z]):\/(.*)$/)
  if (drive) {
    return `/mnt/${drive[1].toLowerCase()}/${drive[2]}`
  }
  return normalized
}

/** Convert WSL path to Windows path. /mnt/c/Users/me → C:\Users\me */
export function toWindowsPath(wslPath: string): string {
  const match = wslPath.match(/^\/mnt\/([a-z])\/(.*)$/)
  if (match) {
    return `${match[1].toUpperCase()}:\\${match[2].replace(/\//g, '\\')}`
  }
  return wslPath
}

/** UNC 路径里的发行版名：\\wsl.localhost\Ubuntu\home\... → Ubuntu；非 WSL UNC 返回 null。 */
export function wslDistroFromUncPath(pathValue: string): string | null {
  const match = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]+([^\\/]+)/i.exec(pathValue)
  const distro = match?.[1]?.trim()
  return distro ? distro : null
}

function parseDistroLines(raw: Buffer, encoding: BufferEncoding): string[] {
  return raw
    .toString(encoding)
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\u0000/g, '').trim())
    .filter(Boolean)
}

function scoreDistroLines(lines: string[]): number {
  if (lines.length === 0) return -1
  let score = 0
  for (const line of lines) {
    if (/[\uFFFD]/.test(line)) score -= 5
    if (/[A-Za-z0-9._ -]/.test(line)) score += 2
    if (/ubuntu/i.test(line)) score += 3
    if (/^[\w.\- ]+$/.test(line)) score += 1
    if (line.length > 64) score -= 2
  }
  return score
}

/** wsl.exe 输出编码随版本/环境变化（默认 UTF-16LE，WSL_UTF8=1 时 UTF-8）：双解码取更可信的一份。 */
export function parseWslDistroList(raw: Buffer): string[] {
  const utf16 = parseDistroLines(raw, 'utf16le')
  const utf8 = parseDistroLines(raw, 'utf8')
  return scoreDistroLines(utf16) >= scoreDistroLines(utf8) ? utf16 : utf8
}

export function listWslDistros(timeoutMs = 8000): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('wsl.exe', ['-l', '-q'], { stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new EnvironmentError('wsl.exe -l -q timed out', '检查 WSL 是否可用'))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new EnvironmentError(`Failed to spawn wsl.exe: ${error.message}`, '确认 Windows 上已安装 WSL'))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? parseWslDistroList(Buffer.concat(chunks)) : [])
    })
  })
}

/** 路径类参数不允许以 '-' 开头（防止被解释成程序选项），且不得含 NUL。 */
function assertSafePath(value: string, label: string): string {
  if (value.startsWith('-')) {
    throw new EnvironmentError(`${label} must not start with "-": ${value}`)
  }
  if (value.includes('\u0000')) {
    throw new EnvironmentError(`${label} contains NUL`)
  }
  return value
}

function execWsl(distro: string, program: string, args: string[], options?: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('wsl.exe', ['-d', distro, '-e', program, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    const timer =
      options?.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            child.kill('SIGTERM')
          }, options.timeoutMs)
        : undefined
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new EnvironmentError(`Failed to spawn wsl.exe: ${error.message}`, '确认 Windows 上已安装 WSL'))
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal: signal ?? undefined, timedOut, stdout, stderr })
    })
    if (options?.stdin !== undefined) {
      child.stdin?.write(options.stdin)
    }
    child.stdin?.end()
  })
}

async function mustExec(distro: string, program: string, args: string[], options?: RunOptions): Promise<RunResult> {
  const result = await execWsl(distro, program, args, options)
  if (result.code !== 0) {
    throw new EnvironmentError(`wsl[${distro}] ${program} failed (code ${result.code}): ${result.stderr.trim() || args.join(' ')}`)
  }
  return result
}

const DEFAULT_TIMEOUT_MS = 20000

export function createWslEnvironment(distro: string): EnvironmentAdapter {
  const run = (program: string, args: string[], options?: RunOptions) => execWsl(distro, program, args, { timeoutMs: DEFAULT_TIMEOUT_MS, ...options })
  const fsBridge: FsBridge = {
    async readFile(filePath) {
      const result = await mustExec(distro, 'cat', [assertSafePath(filePath, 'path')], { timeoutMs: DEFAULT_TIMEOUT_MS })
      return result.stdout
    },
    async writeFile(filePath, content) {
      // 内容经 stdin 流入 tee，不进命令行参数。
      await mustExec(distro, 'tee', [assertSafePath(filePath, 'path')], { stdin: content, timeoutMs: DEFAULT_TIMEOUT_MS })
    },
    async exists(filePath) {
      const result = await run('test', ['-e', assertSafePath(filePath, 'path')])
      return result.code === 0
    },
    async isDirectory(filePath) {
      const result = await run('test', ['-d', assertSafePath(filePath, 'path')])
      return result.code === 0
    },
    async listDir(dirPath) {
      const result = await mustExec(distro, 'ls', ['-1', '-p', '-A', assertSafePath(dirPath, 'dir')], { timeoutMs: DEFAULT_TIMEOUT_MS })
      return result.stdout
        .split('\n')
        .map((line) => line.replace(/\r$/, ''))
        .filter(Boolean)
        .map((name) => (name.endsWith('/') ? { name: name.slice(0, -1), kind: 'dir' as const } : { name, kind: 'file' as const }))
        .sort((a, b) => a.name.localeCompare(b.name))
    },
    async glob(dirPath) {
      const result = await run('find', [assertSafePath(dirPath, 'dir'), '-type', 'f'])
      if (result.code !== 0) return []
      const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`
      return result.stdout
        .split('\n')
        .map((line) => line.replace(/\r$/, '').trim())
        .filter((line) => line.startsWith(prefix))
        .map((line) => line.slice(prefix.length))
        .sort()
    },
    async mkdir(dirPath) {
      await mustExec(distro, 'mkdir', ['-p', assertSafePath(dirPath, 'dir')], { timeoutMs: DEFAULT_TIMEOUT_MS })
    },
    async rename(fromPath, toPath) {
      await mustExec(distro, 'mv', [assertSafePath(fromPath, 'from'), assertSafePath(toPath, 'to')], { timeoutMs: DEFAULT_TIMEOUT_MS })
    },
    async removeFile(filePath) {
      await mustExec(distro, 'rm', ['-f', assertSafePath(filePath, 'path')], { timeoutMs: DEFAULT_TIMEOUT_MS })
    },
    async removeTree(dirPath) {
      await mustExec(distro, 'rm', ['-rf', assertSafePath(dirPath, 'dir')], { timeoutMs: DEFAULT_TIMEOUT_MS })
    },
    async realpath(filePath) {
      const result = await mustExec(distro, 'realpath', [assertSafePath(filePath, 'path')], { timeoutMs: DEFAULT_TIMEOUT_MS })
      return result.stdout.trim()
    },
    async sha256(filePath) {
      const result = await run('sha256sum', [assertSafePath(filePath, 'path')])
      if (result.code !== 0) return null
      return result.stdout.trim().split(/\s+/)[0] ?? null
    },
  }

  return {
    id: `wsl:${distro}`,
    fs: fsBridge,
    async homeDir() {
      const result = await mustExec(distro, 'bash', ['-lc', 'printf %s "$HOME"'], { timeoutMs: DEFAULT_TIMEOUT_MS })
      const home = result.stdout.trim()
      if (!home.startsWith('/')) throw new EnvironmentError(`wsl[${distro}] home probe returned "${home}"`)
      return home
    },
    async resolveUserPath(inputPath) {
      const trimmed = inputPath.trim()
      if (trimmed === '~' || trimmed.startsWith('~/')) {
        const home = await this.homeDir()
        const rest = trimmed.slice(1).replace(/^\/+/, '')
        return rest ? `${home}/${rest}` : home
      }
      return trimmed
    },
    async which(bin) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)) return null
      const result = await run('bash', ['-lc', `command -v ${bin}`])
      const line = result.stdout.split('\n').find((entry) => entry.trim())
      return result.code === 0 && line ? line.trim() : null
    },
    run,
  }
}

/** §4.2 通道一前置探测：distro 内 node ≥20，缺失时给回退指引。 */
export async function ensureWslNode(env: EnvironmentAdapter): Promise<string> {
  const nodePath = await env.which('node')
  if (!nodePath) {
    throw new EnvironmentError(`node not found in ${env.id}`, '在发行版内安装 Node.js ≥20（如 apt install nodejs），或改用 Windows 侧执行')
  }
  const result = await env.run(nodePath, ['--version'])
  const major = Number.parseInt(/^v?(\d+)/.exec(result.stdout.trim())?.[1] ?? '', 10)
  if (result.code !== 0 || !Number.isFinite(major) || major < 20) {
    throw new EnvironmentError(`node version in ${env.id} is too old (${result.stdout.trim() || 'unknown'}), require >= 20`, '升级发行版内 Node.js 后重试')
  }
  return nodePath
}
