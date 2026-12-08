import vm from 'node:vm'
import type { BrowserRunOp, BrowserRunWorkerInbound, BrowserRunWorkerOutbound } from './protocol'

/**
 * browser_run 的 UtilityProcess 入口。
 *
 * 用户脚本在 `vm` 的新上下文里执行，只拿得到一个受限 `wb` Facade；脚本作用域里没有
 * require / import / process / fs / child_process。这是权限收敛 + 进程隔离，
 * **不是硬安全沙箱**（`node:vm` 本身不能作为不可信代码的边界）。
 */

const parentPort = (process as unknown as { parentPort?: { on: (event: string, listener: (event: { data: BrowserRunWorkerInbound }) => void) => void; postMessage: (message: BrowserRunWorkerOutbound) => void } }).parentPort

const MAX_CODE_LENGTH = 20_000

let rpcSeq = 0
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

function post(message: BrowserRunWorkerOutbound): void {
  parentPort?.postMessage(message)
}

function rpc(op: BrowserRunOp, ...args: unknown[]): Promise<unknown> {
  rpcSeq += 1
  const id = rpcSeq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    post({ type: 'rpc', id, op, args })
  })
}

function safeResult(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown
  } catch {
    return String(value)
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`browser_run timed out after ${timeoutMs}ms`)), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

async function run(code: string, timeoutMs: number): Promise<void> {
  const startedAt = Date.now()
  try {
    if (code.length > MAX_CODE_LENGTH) throw new Error(`Script exceeds ${MAX_CODE_LENGTH} characters.`)
    const wb = Object.freeze({
      goto: (url: string) => rpc('goto', url),
      click: (selector: string) => rpc('click', selector),
      fill: (selector: string, value: string) => rpc('fill', selector, value),
      press: (key: string) => rpc('press', key),
      select: (selector: string, values: string[]) => rpc('select', selector, values),
      hover: (selector: string) => rpc('hover', selector),
      scroll: (direction: 'up' | 'down' | 'top' | 'bottom', amount?: number) => rpc('scroll', direction, amount),
      waitForText: (text: string, timeout?: number) => rpc('waitForText', text, timeout),
      waitForSelector: (selector: string, timeout?: number) => rpc('waitForSelector', selector, timeout),
      text: (selector: string) => rpc('text', selector),
      title: () => rpc('title'),
      url: () => rpc('url'),
      screenshot: () => rpc('screenshot'),
    })
    const sandbox = {
      wb,
      console: {
        log: (...args: unknown[]) => console.log('[browser_run]', ...args),
        info: (...args: unknown[]) => console.info('[browser_run]', ...args),
        warn: (...args: unknown[]) => console.warn('[browser_run]', ...args),
        error: (...args: unknown[]) => console.error('[browser_run]', ...args),
      },
      setTimeout,
      clearTimeout,
    }
    const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: 'browser-run.js' })
    // vm 的 timeout 只约束同步执行；异步整体超时由这里的 withTimeout 与主进程双重兜底。
    const promise = script.runInNewContext(sandbox, { timeout: timeoutMs }) as Promise<unknown>
    const result = await withTimeout(Promise.resolve(promise), timeoutMs)
    post({ type: 'done', ok: true, result: safeResult(result), durationMs: Date.now() - startedAt })
  } catch (error) {
    post({ type: 'done', ok: false, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - startedAt })
  }
}

parentPort?.on('message', (event) => {
  const message = event.data
  if (message.type === 'rpc-result') {
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.ok) entry.resolve(message.value)
    else entry.reject(new Error(message.error ?? 'Browser RPC failed.'))
    return
  }
  if (message.type === 'run') void run(message.code, message.timeoutMs)
})

post({ type: 'ready' })
