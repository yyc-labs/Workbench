import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { type Browser, type BrowserContext, chromium } from 'playwright-core'

/** mode=agent 由 Agent 托管；mode=user 是用户打开的共享可见窗口（同样带 CDP，Agent 可接管）。 */
export interface EdgeSessionRecord {
  mode: 'agent' | 'user'
  pid: number
  port?: number
  startedAt: number
}

/** 标签迁移/恢复用的快照：按会话与项目记录 URL，进程重启或切到可见窗口时重开。 */
export interface PersistedBrowserTab {
  threadId: string
  projectPath: string
  url: string
  active: boolean
}

export interface EdgeConnection {
  browser: Browser
  context: BrowserContext
}

/** 浏览器磁盘缓存上限：Agent 浏览的多是文档页，64MB 已经够用，不必默认背 256MB 的常驻缓存。 */
const CACHE_DIR_SIZE_BYTES = 64 * 1024 * 1024

export function browserAgentRoot(userDataPath: string): string {
  return join(resolve(userDataPath), 'browser-agent')
}

export function resolveBrowserAgentProfilePath(userDataPath: string, profileName: string): string {
  // profileName 已在 shared 归一化层做过白名单校验；这里再兜底一次防路径逃逸。
  const safe = /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(profileName) ? profileName : 'default'
  return join(browserAgentRoot(userDataPath), 'profile', safe)
}

export function resolveBrowserAgentSessionPath(userDataPath: string): string {
  return join(browserAgentRoot(userDataPath), 'session.json')
}

export async function ensureBrowserAgentProfile(profilePath: string): Promise<void> {
  await mkdir(profilePath, { recursive: true })
}

/** 用户是否在该 profile 里开启了 Chromium 自带的“恢复上次会话”。 */
export async function readNativeSessionRestore(profilePath: string): Promise<boolean> {
  for (const filePath of [join(profilePath, 'Default', 'Preferences'), join(profilePath, 'Preferences')]) {
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8')) as { session?: { restore_on_startup?: unknown } }
      if (parsed?.session?.restore_on_startup === 1) return true
    } catch {
      // 文件不存在或损坏：继续看下一个候选位置。
    }
  }
  return false
}

export async function readEdgeSession(userDataPath: string): Promise<EdgeSessionRecord | null> {
  try {
    const raw = await readFile(resolveBrowserAgentSessionPath(userDataPath), 'utf8')
    const parsed = JSON.parse(raw) as Partial<EdgeSessionRecord>
    if ((parsed.mode === 'agent' || parsed.mode === 'user') && typeof parsed.pid === 'number') {
      return { mode: parsed.mode, pid: parsed.pid, port: typeof parsed.port === 'number' ? parsed.port : undefined, startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : Date.now() }
    }
  } catch {
    // 无会话文件或内容损坏：按无会话处理。
  }
  return null
}

export async function writeEdgeSession(userDataPath: string, record: EdgeSessionRecord): Promise<void> {
  await mkdir(browserAgentRoot(userDataPath), { recursive: true })
  await writeFile(resolveBrowserAgentSessionPath(userDataPath), JSON.stringify(record), 'utf8')
}

export async function clearEdgeSession(userDataPath: string): Promise<void> {
  await unlink(resolveBrowserAgentSessionPath(userDataPath)).catch(() => undefined)
}

function resolveLastTabsPath(userDataPath: string): string {
  return join(browserAgentRoot(userDataPath), 'last-tabs.json')
}

export async function readLastTabs(userDataPath: string): Promise<PersistedBrowserTab[]> {
  try {
    const raw = await readFile(resolveLastTabsPath(userDataPath), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is PersistedBrowserTab => Boolean(item) && typeof item === 'object' && typeof (item as PersistedBrowserTab).url === 'string' && typeof (item as PersistedBrowserTab).threadId === 'string')
      .map((item) => ({
        threadId: item.threadId,
        projectPath: typeof item.projectPath === 'string' ? item.projectPath : '',
        url: item.url,
        active: item.active === true,
      }))
      .slice(0, 40)
  } catch {
    return []
  }
}

export async function writeLastTabs(userDataPath: string, tabs: readonly PersistedBrowserTab[]): Promise<void> {
  await mkdir(browserAgentRoot(userDataPath), { recursive: true })
  await writeFile(resolveLastTabsPath(userDataPath), JSON.stringify(tabs.slice(0, 40)), 'utf8')
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function killProcess(pid: number): void {
  try {
    process.kill(pid)
  } catch {
    // 已退出或权限不足：交给后续状态探测。
  }
}

function defaultExecutableCandidates(): string[] {
  if (process.platform === 'win32') {
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const localAppData = process.env.LOCALAPPDATA || ''
    return [
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData ? [join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
    ]
  }
  if (process.platform === 'darwin') {
    return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
  }
  return ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
}

export function resolveBrowserExecutable(explicitPath?: string): string | null {
  const explicit = explicitPath?.trim()
  if (explicit && existsSync(explicit)) return explicit
  for (const candidate of defaultExecutableCandidates()) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

export function buildAgentEdgeArgs(input: { port: number; profilePath: string; headless: boolean }): string[] {
  return [
    '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-bubble',
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${input.port}`,
    `--user-data-dir=${input.profilePath}`,
    `--disk-cache-size=${CACHE_DIR_SIZE_BYTES}`,
    // 窗口最小化/被遮挡时不要节流渲染与计时器，否则 Playwright 的 visible/stable 检查会一直超时。
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
    ...(input.headless ? ['--headless=new'] : []),
  ]
}

export async function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        if (!port) {
          reject(new Error('Unable to allocate a loopback port.'))
          return
        }
        resolvePort(port)
      })
    })
  })
}

export async function probeCdp(port: number, timeoutMs = 1_500): Promise<boolean> {
  return new Promise((resolveProbe) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: timeoutMs }, (response) => {
      response.resume()
      response.once('end', () => resolveProbe((response.statusCode ?? 500) >= 200 && (response.statusCode ?? 500) < 300))
    })
    request.once('timeout', () => {
      request.destroy()
      resolveProbe(false)
    })
    request.once('error', () => resolveProbe(false))
  })
}

export async function connectOverCdp(port: number, attempts = 12, timeoutMs = 1_000): Promise<EdgeConnection> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      // noDefaults 保住浏览器自身的下载 delegate（Playwright 默认接管会让下载改名进临时目录）。
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: timeoutMs, noDefaults: true })
      const context = browser.contexts()[0]
      if (!context) {
        await browser.close().catch(() => undefined)
        throw new Error('CDP connected without a browser context.')
      }
      return { browser, context }
    } catch (error) {
      lastError = error
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Unable to connect over CDP.')
}

export async function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolveExit) => {
    const timer = setTimeout(resolveExit, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveExit()
    })
  })
}

export function spawnAgentEdge(executablePath: string, args: string[], headless: boolean): ChildProcess {
  return spawn(executablePath, args, { stdio: 'ignore', windowsHide: headless })
}
