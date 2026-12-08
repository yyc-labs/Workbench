import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { utilityProcess } from 'electron'
import type { Page } from 'playwright-core'
import { createBrowserRunFacade } from './facade'
import type { BrowserRunOp, BrowserRunWorkerInbound, BrowserRunWorkerOutbound } from './protocol'

export interface BrowserRunOutcome {
  ok: boolean
  result?: unknown
  error?: string
  durationMs: number
}

const MAX_CODE_LENGTH = 20_000

function resolveWorkerPath(): string {
  const packaged = join(process.resourcesPath, 'app.asar.unpacked', 'out', 'main', 'browserRunWorker.js')
  if (existsSync(packaged)) return packaged
  return join(__dirname, 'browserRunWorker.js')
}

/**
 * 在独立 UtilityProcess 里执行受信脚本。主进程只做 Facade RPC：
 * 页面动作仍走同一个 Playwright Page，URL 策略 / 跨 scope 审批已经在拿到 page 之前完成。
 */
export function executeBrowserRun(input: { code: string; page: Page; navigate: (url: string) => Promise<void>; timeoutMs: number }): Promise<BrowserRunOutcome> {
  const startedAt = Date.now()
  const code = input.code.trim()
  if (!code) return Promise.resolve({ ok: false, error: 'code is required', durationMs: 0 })
  if (code.length > MAX_CODE_LENGTH) return Promise.resolve({ ok: false, error: `Script exceeds ${MAX_CODE_LENGTH} characters.`, durationMs: 0 })

  const facade = createBrowserRunFacade({ page: input.page, navigate: input.navigate })
  const child = utilityProcess.fork(resolveWorkerPath(), [], { stdio: 'pipe' })
  // 不读 pipe 会让子进程在日志多时被背压卡住；结果本身走 postMessage。
  child.stdout?.resume()
  child.stderr?.resume()

  return new Promise<BrowserRunOutcome>((resolve) => {
    let settled = false
    const finish = (outcome: BrowserRunOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill()
      } catch {
        // 已退出。
      }
      resolve(outcome)
    }
    const timer = setTimeout(() => finish({ ok: false, error: `browser_run timed out after ${input.timeoutMs}ms`, durationMs: Date.now() - startedAt }), input.timeoutMs + 2_000)

    child.on('message', (message: BrowserRunWorkerOutbound) => {
      if (message.type === 'rpc') {
        void facade
          .handle(message.op as BrowserRunOp, message.args)
          .then((value) => child.postMessage({ type: 'rpc-result', id: message.id, ok: true, value } satisfies BrowserRunWorkerInbound))
          .catch((error: unknown) => child.postMessage({ type: 'rpc-result', id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) } satisfies BrowserRunWorkerInbound))
        return
      }
      if (message.type === 'done') {
        finish({ ok: message.ok, ...(message.result !== undefined ? { result: message.result } : {}), ...(message.error ? { error: message.error } : {}), durationMs: message.durationMs })
      }
    })
    child.on('exit', () => {
      finish({ ok: false, error: 'The browser_run worker exited before returning a result.', durationMs: Date.now() - startedAt })
    })

    child.postMessage({ type: 'run', code, timeoutMs: input.timeoutMs } satisfies BrowserRunWorkerInbound)
  })
}
