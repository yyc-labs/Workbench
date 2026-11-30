import { execSync, spawn } from 'child_process'
import { parseWslDistroList, toWindowsPath as toWindowsPathPure, toWslPath as toWslPathPure } from '../../infrastructure/environment/wsl'

export interface WslStatus {
  available: boolean
  distro: string
}

class WslBridge {
  private _available: boolean | null = null
  private _distro: string | null = null
  private _shell: string | null = null
  private _shellDetected = false

  private execWithArgs(args: string[], cmdLabel: string, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn('wsl.exe', args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      let out = ''
      let err = ''

      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString()
      })
      child.stderr?.on('data', (d: Buffer) => {
        err += d.toString()
      })

      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new Error(`WSL command timed out after ${timeoutMs}ms: ${cmdLabel}`))
      }, timeoutMs)

      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) {
          resolve(out.trim())
        } else {
          reject(new Error(err.trim() || `WSL command exited with code ${code}: ${cmdLabel}`))
        }
      })

      child.on('error', (e) => {
        clearTimeout(timer)
        reject(new Error(`Failed to spawn wsl.exe: ${e.message}`))
      })
    })
  }

  private resolveDistros(raw: Buffer): string[] {
    return parseWslDistroList(raw)
  }

  /** Host-only check: is WSL installed and what distro name should be used? */
  isAvailable(): boolean {
    if (this._available !== null) return this._available
    try {
      execSync('wsl.exe --status', { stdio: 'pipe', timeout: 5000 })
      this._available = true

      // wsl.exe output encoding varies by environment/version (UTF-16LE by default,
      // UTF-8 when WSL_UTF8=1). Parse both, then pick the most plausible lines.
      const distroBuf = execSync('wsl.exe -l -q', { timeout: 5000 })
      const distros = this.resolveDistros(distroBuf)
      // Prefer Ubuntu, fall back to first listed
      this._distro = distros.find((d) => d.toLowerCase().includes('ubuntu')) || distros[0] || 'Ubuntu'

      return true
    } catch {
      this._available = false
      return false
    }
  }

  getDistro(): string {
    this.isAvailable()
    return this._distro ?? 'Ubuntu'
  }

  /**
   * Host-only check: is the target distro already running? `--list --running`
   * never wakes the VM — unlike any `-d <distro>` exec. Use this to gate
   * background probes (session listing, shell detection) so passive refreshes
   * cannot trigger a WSL cold start.
   */
  isDistroRunning(distro?: string): boolean {
    const target = (distro?.trim() || this.getDistro()).toLowerCase()
    try {
      const buf = execSync('wsl.exe --list --running', { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
      return this.resolveDistros(buf).some((name) => name.toLowerCase() === target)
    } catch {
      return false
    }
  }

  /**
   * True when a host path lives on a `\\wsl.localhost\<distro>` / `\\wsl$\<distro>`
   * share whose distro is not currently running. Background sweeps (startup scans,
   * backfill queues, watchers) must skip such paths: any fs touch on the UNC
   * auto-starts the distro VM.
   */
  isWslUncAsleep(pathValue: string): boolean {
    if (process.platform !== 'win32') return false
    const match = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]+([^\\/]+)/i.exec(pathValue)
    if (!match) return false
    return !this.isDistroRunning(match[1])
  }

  private detectShell(): string {
    if (this._shellDetected) return this._shell ?? 'sh'
    this._shellDetected = true
    if (!this.isAvailable()) {
      this._shell = 'sh'
      return this._shell
    }
    try {
      execSync(`wsl.exe -d "${this.getDistro()}" -e bash -c "echo ok"`, { stdio: 'pipe', timeout: 5000 })
      this._shell = 'bash'
    } catch {
      this._shell = 'sh'
    }
    return this._shell
  }

  /** Returns the detected shell: 'bash' or 'sh'. Call after isAvailable() returns true. */
  getShell(): string {
    return this.detectShell()
  }

  /** Convert Windows path to WSL path. 规则单源在 infrastructure/environment/wsl.ts（docs/todo/22 §4.2）。 */
  toWslPath(windowsPath: string): string {
    return toWslPathPure(windowsPath)
  }

  /** Convert WSL path to Windows path. /mnt/c/Users/me → C:\Users\me */
  toWindowsPath(wslPath: string): string {
    return toWindowsPathPure(wslPath)
  }

  /** Execute a command inside WSL. Async, non-blocking. */
  exec(cmd: string, timeoutMs = 15000): Promise<string> {
    const distro = this.getDistro()
    const shell = this.getShell()
    const shellFlag = shell === 'bash' ? '-lc' : '-c'
    return this.execWithArgs(['-d', distro, '-e', shell, shellFlag, cmd], cmd, timeoutMs)
  }

  /** Execute a command in interactive login bash so ~/.bashrc is loaded exactly like a terminal session. */
  execBashInteractiveLogin(cmd: string, timeoutMs = 15000): Promise<string> {
    const distro = this.getDistro()
    return this.execWithArgs(['-d', distro, '-e', 'bash', '-ilc', cmd], `bash -ilc ${cmd}`, timeoutMs)
  }

  async hasTmux(): Promise<boolean> {
    if (!this.isAvailable()) return false
    try {
      await this.exec('command -v tmux')
      return true
    } catch {
      return false
    }
  }
}

export const wslBridge = new WslBridge()
