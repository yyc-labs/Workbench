import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { DirEntry, EnvironmentAdapter, FsBridge, RunOptions, RunResult } from './environment'

/**
 * 本进程文件系统环境（docs/todo/22 §4.3）：
 * - Windows 上 id='windows'；
 * - WSL 内运行 CLI 时 id=`wsl:${WSL_DISTRO_NAME}`，同样走 node:fs（§4.3 第三行）。
 */

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

const fsBridge: FsBridge = {
  async readFile(filePath) {
    return fs.readFile(filePath, 'utf8')
  },
  async writeFile(filePath, content) {
    await fs.writeFile(filePath, content, 'utf8')
  },
  async exists(filePath) {
    try {
      await fs.stat(filePath)
      return true
    } catch {
      return false
    }
  },
  async isDirectory(filePath) {
    try {
      const stat = await fs.stat(filePath)
      return stat.isDirectory()
    } catch {
      return false
    }
  },
  async listDir(dirPath) {
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    return entries.map((entry): DirEntry => ({ name: entry.name, kind: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other' })).sort((a, b) => a.name.localeCompare(b.name))
  },
  async glob(dirPath) {
    const out: string[] = []
    const walk = async (current: string, prefix: string): Promise<void> => {
      let entries: DirEntry[]
      try {
        const dirents = await fs.readdir(current, { withFileTypes: true })
        entries = dirents.map((entry): DirEntry => ({ name: entry.name, kind: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other' }))
      } catch {
        return
      }
      for (const entry of entries) {
        const abs = path.join(current, entry.name)
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.kind === 'dir') await walk(abs, rel)
        else if (entry.kind === 'file') out.push(rel)
      }
    }
    await walk(dirPath, '')
    return out.sort()
  },
  async mkdir(dirPath) {
    await fs.mkdir(dirPath, { recursive: true })
  },
  async rename(fromPath, toPath) {
    await fs.rename(fromPath, toPath)
  },
  async removeFile(filePath) {
    await fs.rm(filePath, { force: true })
  },
  async removeTree(dirPath) {
    await fs.rm(dirPath, { recursive: true, force: true })
  },
  async realpath(filePath) {
    return fs.realpath(filePath)
  },
  async sha256(filePath) {
    try {
      const buffer = await fs.readFile(filePath)
      return createHash('sha256').update(buffer).digest('hex')
    } catch {
      return null
    }
  },
}

function runLocal(command: string, args: string[], options?: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options?.cwd,
      env: options?.env ? { ...process.env, ...options.env } : process.env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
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
        : null
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer)
      resolve({ code, signal: signal ?? undefined, timedOut, stdout, stderr })
    })
    if (options?.stdin !== undefined) {
      child.stdin?.write(options.stdin)
    }
    child.stdin?.end()
  })
}

export function createWindowsEnvironment(): EnvironmentAdapter {
  const inWsl = Boolean(process.env.WSL_DISTRO_NAME)
  return {
    id: inWsl ? `wsl:${process.env.WSL_DISTRO_NAME}` : 'windows',
    fs: fsBridge,
    async homeDir() {
      return inWsl ? os.homedir() : (process.env.USERPROFILE ?? os.homedir())
    },
    async resolveUserPath(inputPath) {
      const trimmed = inputPath.trim()
      if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
        const home = await this.homeDir()
        return path.join(home, trimmed.slice(1).replace(/^[\\/]+/, ''))
      }
      if (inWsl) return trimmed
      return path.resolve(trimmed)
    },
    async which(bin) {
      const safe = shellSafeName(bin)
      if (!safe) return null
      const result = inWsl ? await runLocal('bash', ['-lc', `command -v ${safe}`], { timeoutMs: 5000 }) : await runLocal('where', [safe], { timeoutMs: 5000 })
      const line = result.stdout.split(/\r?\n/).find((entry) => entry.trim())
      return result.code === 0 && line ? line.trim() : null
    },
    run: (command, args, options) => runLocal(command, args, options),
  }
}

/** bash -lc 固定片段只允许安全命令名（which 探测），杜绝把任意输入带进 shell。 */
function shellSafeName(bin: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin) ? bin : null
}

export { toPosix }
