/** 受信模式：主进程 ↔ UtilityProcess 的受限 RPC 协议。 */

export type BrowserRunOp = 'goto' | 'click' | 'fill' | 'press' | 'select' | 'hover' | 'scroll' | 'waitForText' | 'waitForSelector' | 'text' | 'title' | 'url' | 'screenshot'

export type BrowserRunWorkerInbound = { type: 'run'; code: string; timeoutMs: number } | { type: 'rpc-result'; id: number; ok: boolean; value?: unknown; error?: string }

export type BrowserRunWorkerOutbound = { type: 'rpc'; id: number; op: BrowserRunOp; args: unknown[] } | { type: 'done'; ok: boolean; result?: unknown; error?: string; durationMs: number } | { type: 'ready' }
