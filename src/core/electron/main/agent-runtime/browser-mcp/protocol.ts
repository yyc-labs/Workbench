/**
 * 内置浏览器 MCP Server 的 JSON-RPC 协议层（纯函数，便于单测）。
 *
 * 只暴露本机 Agent 已有的 browser_* 工具；工具执行由调用方注入，
 * 因此这里不 import electron / 浏览器服务，测试可以直接驱动。
 */
import { LOCAL_AGENT_TOOL_SPEC_BY_NAME, LOCAL_AGENT_TOOL_SPECS } from '../../local-agent/tools/specs'

export const BROWSER_MCP_SERVER_NAME = 'workbench-browser'
export const BROWSER_MCP_SERVER_VERSION = '1.0.0'

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18'])

export interface BrowserMcpImage {
  dataUrl: string
  mimeType: string
  width: number
  height: number
  label?: string
}

export interface BrowserMcpToolOutcome {
  ok: boolean
  summary: string
  detail?: string
  error?: string
  code?: string
  image?: BrowserMcpImage
}

export type BrowserMcpToolCaller = (name: string, args: Record<string, unknown>) => Promise<BrowserMcpToolOutcome>

export const BROWSER_MCP_TOOL_SPECS = LOCAL_AGENT_TOOL_SPECS.filter((spec) => spec.source === 'app' && spec.name.startsWith('browser_'))
/** ask_user：让 ACP Agent 经 MCP 向用户提问，绕开部分 Agent 不发 elicitation/create 的限制。 */
export const ASK_USER_TOOL_SPEC = LOCAL_AGENT_TOOL_SPEC_BY_NAME.get('ask_user')

const MCP_TOOL_SPECS = ASK_USER_TOOL_SPEC ? [...BROWSER_MCP_TOOL_SPECS, ASK_USER_TOOL_SPEC] : BROWSER_MCP_TOOL_SPECS
const MCP_TOOLS = MCP_TOOL_SPECS.map((spec) => ({ name: spec.name, description: spec.description, inputSchema: spec.parameters }))

export interface McpDispatchResult {
  status: number
  /** 空对象表示通知：按规范回 202，不带 JSON-RPC 响应体。 */
  body?: unknown
}

type JsonRpcId = string | number | null

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function jsonRpcResult(id: JsonRpcId, result: unknown): McpDispatchResult {
  return { status: 200, body: { jsonrpc: '2.0', id, result } }
}

function jsonRpcError(id: JsonRpcId, code: number, message: string, status = 200): McpDispatchResult {
  return { status, body: { jsonrpc: '2.0', id, error: { code, message } } }
}

function initializeResult(params: Record<string, unknown> | null): unknown {
  const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
  return {
    protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : '2025-03-26',
    capabilities: { tools: {} },
    serverInfo: { name: BROWSER_MCP_SERVER_NAME, title: 'Workbench Browser', version: BROWSER_MCP_SERVER_VERSION },
  }
}

function outcomeText(outcome: BrowserMcpToolOutcome): string {
  const parts = [outcome.summary]
  if (outcome.detail) parts.push(outcome.detail)
  if (!outcome.ok && outcome.error && outcome.error !== outcome.summary) parts.push(outcome.error)
  return parts.filter(Boolean).join('\n\n')
}

function toolResult(outcome: BrowserMcpToolOutcome): unknown {
  const content: unknown[] = [{ type: 'text', text: outcomeText(outcome) }]
  const match = /^data:([^;]+);base64,(.*)$/s.exec(outcome.image?.dataUrl ?? '')
  if (match) content.push({ type: 'image', data: match[2], mimeType: match[1] })
  return { content, isError: !outcome.ok }
}

async function callToolResult(callTool: BrowserMcpToolCaller, params: Record<string, unknown> | null): Promise<unknown> {
  const name = typeof params?.name === 'string' ? params.name : ''
  const args = asRecord(params?.arguments) ?? {}
  if (!MCP_TOOL_SPECS.some((spec) => spec.name === name)) {
    return { content: [{ type: 'text', text: `Unknown tool: ${name || '(empty)'}` }], isError: true }
  }
  try {
    return toolResult(await callTool(name, args))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { content: [{ type: 'text', text: `Tool ${name} failed: ${message}` }], isError: true }
  }
}

export function createMcpDispatcher(callTool: BrowserMcpToolCaller, browserEnabled: () => boolean = () => true) {
  const listTools = () => MCP_TOOL_SPECS.filter((spec) => spec.name === 'ask_user' || browserEnabled()).map((spec) => ({ name: spec.name, description: spec.description, inputSchema: spec.parameters }))
  return {
    async dispatch(message: unknown): Promise<McpDispatchResult> {
      const record = asRecord(message)
      if (!record || typeof record.method !== 'string') return jsonRpcError(null, -32600, 'Invalid Request', 400)
      const id: JsonRpcId = typeof record.id === 'string' || typeof record.id === 'number' ? record.id : null
      const params = asRecord(record.params)
      // JSON-RPC 通知没有 id：不能回响应体，按 MCP 的 HTTP 语义回 202。
      if (!('id' in record)) return { status: 202 }
      switch (record.method) {
        case 'initialize':
          return jsonRpcResult(id, initializeResult(params))
        case 'ping':
          return jsonRpcResult(id, {})
        case 'tools/list':
          return jsonRpcResult(id, { tools: listTools() })
        case 'tools/call':
          return jsonRpcResult(id, await callToolResult(callTool, params))
        default:
          return jsonRpcError(id, -32601, `Method not found: ${record.method}`)
      }
    },
  }
}
