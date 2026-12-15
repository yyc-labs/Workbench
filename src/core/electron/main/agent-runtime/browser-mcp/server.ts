/**
 * 内置浏览器 MCP Server（HTTP 传输）。
 *
 * ACP Agent 声明 mcpCapabilities.http 时，按会话向 session/new / session/load 注入本服务配置：
 * Agent 拿到 url + Bearer token 后通过 MCP 调用 browser_* 工具，主进程再转给浏览器服务执行。
 * token 与会话绑定，工具调用因此始终落在正确的项目与 tab scope 上；服务本身只监听 loopback。
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AgentSessionRef } from '../../../../shared/agentRuntime/types'
import { BROWSER_MCP_SERVER_NAME, type BrowserMcpToolCaller, type BrowserMcpToolOutcome, createMcpDispatcher } from './protocol'

export interface BrowserMcpSessionContext {
  projectId: string
  projectPath: string
  /** 浏览器 tab 归属 scope：ACP 会话之间互不串 tab。 */
  scopeId: string
  /** ask_user 用：发起调用的 ACP 会话；建会话前为 null，rebind 后解析为正式 ref。 */
  sessionRef?: () => AgentSessionRef | null
}

/** ACP session/new / session/load 的 mcpServers 条目（http 形态）。 */
export interface BrowserMcpHttpServerEntry {
  type: 'http'
  name: string
  url: string
  headers: Array<{ name: string; value: string }>
}

export interface BrowserMcpServerDeps {
  callTool: (input: BrowserMcpSessionContext & { name: string; args: Record<string, unknown> }) => Promise<BrowserMcpToolOutcome>
  /** browser_* 工具是否可用；ask_user 不受此开关约束，始终可用。 */
  isEnabled: () => boolean
}

export interface BrowserMcpServer {
  /** 为会话发放服务配置；浏览器关闭时返回 null，调用方按「未注入」处理。 */
  issue(context: BrowserMcpSessionContext): Promise<BrowserMcpHttpServerEntry | null>
  dispose(): Promise<void>
}

const MCP_PATH = '/mcp'
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MAX_SESSIONS = 500

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    let size = 0
    const chunks: Buffer[] = []
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        finish(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => finish(null))
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  })
  res.end(data)
}

function bearerToken(req: IncomingMessage): string {
  const header = req.headers.authorization
  if (typeof header !== 'string') return ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1].trim() : ''
}

export function createBrowserMcpServer(deps: BrowserMcpServerDeps): BrowserMcpServer {
  const sessions = new Map<string, BrowserMcpSessionContext>()
  /** 每个请求按 token 绑定上下文，闭包里注入项目路径；并发请求之间不共享状态。 */
  const dispatcherFor = (context: BrowserMcpSessionContext): ReturnType<typeof createMcpDispatcher> => {
    const callTool: BrowserMcpToolCaller = (name, args) => deps.callTool({ ...context, name, args })
    return createMcpDispatcher(callTool, deps.isEnabled)
  }

  let startPromise: Promise<string> | null = null
  let httpServer: Server | null = null

  async function ensureStarted(): Promise<string> {
    if (!startPromise) {
      startPromise = new Promise<string>((resolve, reject) => {
        const server = createServer((req, res) => {
          // 主进程兜底：单个请求的异常不能变成未捕获 rejection 把应用带崩。
          handleRequest(req, res).catch(() => {
            try {
              res.writeHead(500)
              res.end()
            } catch {
              /* 连接已断开 */
            }
          })
        })
        server.once('error', (error) => {
          startPromise = null
          reject(error)
        })
        server.listen(0, '127.0.0.1', () => {
          const address = server.address()
          if (!address || typeof address === 'string') {
            server.close()
            startPromise = null
            reject(new Error('Browser MCP server failed to bind a loopback port.'))
            return
          }
          httpServer = server
          resolve(`http://127.0.0.1:${address.port}${MCP_PATH}`)
        })
      })
    }
    return startPromise
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' })
      res.end()
      return
    }
    const path = (req.url ?? '').split('?')[0]
    if (path !== MCP_PATH) {
      res.writeHead(404)
      res.end()
      return
    }
    const token = bearerToken(req)
    const context = token ? sessions.get(token) : undefined
    if (!token || !context) {
      sendJson(res, 401, { error: 'unauthorized' })
      return
    }
    const raw = await readBody(req)
    if (raw === null) {
      sendJson(res, 413, { error: 'payload-too-large' })
      return
    }
    let message: unknown
    try {
      message = JSON.parse(raw)
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    const result = await dispatcherFor(context).dispatch(message)
    if (result.status === 202 || result.body === undefined) {
      res.writeHead(result.status)
      res.end()
      return
    }
    sendJson(res, result.status, result.body)
  }

  return {
    async issue(context) {
      const url = await ensureStarted()
      const token = randomUUID()
      // 会话数有界：超出后淘汰最早签发的 token（Agent 侧已断开的会话不会再调用）。
      while (sessions.size >= MAX_SESSIONS) {
        const oldest = sessions.keys().next().value
        if (oldest === undefined) break
        sessions.delete(oldest)
      }
      sessions.set(token, context)
      return {
        type: 'http',
        name: BROWSER_MCP_SERVER_NAME,
        url,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
      }
    },
    async dispose() {
      sessions.clear()
      const server = httpServer
      httpServer = null
      startPromise = null
      if (!server) return
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
