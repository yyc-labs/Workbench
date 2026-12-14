#!/usr/bin/env node
/**
 * ACP Test Agent（docs/reference/agent-runtime-architecture.md §9.4）。
 *
 * 内部测试平台：以真实 stdio JSON-RPC 扮演 Agent，用场景脚本覆盖协议、消息、宿主与故障。
 * 只写 JSON 到 stdout，诊断信息一律走 stderr。
 */
import readline from 'node:readline'

const scenario = process.env.ACP_TEST_SCENARIO ?? 'happy'
const rejectV2 = process.env.ACP_TEST_REJECT_V2 === '1'

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const respondError = (id, code, message, data) => send({ jsonrpc: '2.0', id, error: { code, message, data } })
const notify = (method, params) => send({ jsonrpc: '2.0', method, params })

let nextSession = 1
let nextAgentRequest = 100
const agentRequests = new Map()
const pendingPrompts = new Map()

function handleMessage(message) {
  if (message.id !== undefined && message.method === undefined) {
    const settle = agentRequests.get(message.id)
    if (settle) {
      agentRequests.delete(message.id)
      settle(message)
    }
    return
  }
  switch (message.method) {
    case 'initialize':
      if (scenario === 'init-crash') {
        process.exit(1)
      }
      if (message.params?.protocolVersion === 2 && rejectV2) {
        respondError(message.id, -32022, 'unsupported protocol version', { supported: [1] })
        return
      }
      respond(message.id, {
        protocolVersion: message.params?.protocolVersion === 2 ? 2 : 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: true } },
      })
      return
    case 'session/new':
      respond(message.id, {
        sessionId: `s-${nextSession++}`,
        models: { availableModels: [{ modelId: 'm1', name: 'Model 1' }], currentModelId: 'm1' },
      })
      return
    case 'session/set_model':
      respond(message.id, {})
      return
    case 'session/load':
      respond(message.id, {})
      return
    case 'session/prompt':
      void runPrompt(message)
      return
    case 'session/cancel': {
      const settle = pendingPrompts.get(message.params?.sessionId)
      if (settle) {
        pendingPrompts.delete(message.params.sessionId)
        settle({ stopReason: 'cancelled' })
      }
      return
    }
    case 'authenticate':
      respond(message.id, {})
      return
    default:
      break
  }
  if (message.id !== undefined) respondError(message.id, -32601, `method not found: ${message.method}`)
}

async function runPrompt(message) {
  const sessionId = message.params.sessionId
  const text = (message.params.prompt ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')

  notify('session/update', { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } } })
  notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '收到：' } } })

  if (scenario === 'permission') {
    const requestId = nextAgentRequest++
    const decision = await new Promise((resolve) => {
      agentRequests.set(requestId, resolve)
      send({
        jsonrpc: '2.0',
        id: requestId,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 'tc-1', title: '执行命令' },
          options: [
            { optionId: 'allow', name: '允许', kind: 'allow_once' },
            { optionId: 'reject', name: '拒绝', kind: 'reject_once' },
          ],
        },
      })
    })
    const optionId = decision?.result?.outcome?.optionId
    notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: optionId ? `权限:${optionId}` : '权限:无' } },
    })
  } else if (scenario === 'unknown') {
    notify('session/update', { sessionId, update: { sessionUpdate: 'future_update', content: { type: 'hologram', payload: 1 } } })
  } else if (scenario === 'tool') {
    notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-2', title: '读取', kind: 'read', status: 'pending' } })
    notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-2', status: 'completed', rawOutput: 'ok' } })
  }

  notify('session/update', { sessionId, update: { sessionUpdate: 'usage_update', inputTokens: 1, outputTokens: 2, used: 10, size: 100 } })
  notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成' } } })

  const result = await new Promise((resolve) => {
    pendingPrompts.set(sessionId, resolve)
    setTimeout(() => resolve({ stopReason: 'end_turn' }), 20)
  })
  pendingPrompts.delete(sessionId)
  respond(message.id, result)
}

const reader = readline.createInterface({ input: process.stdin })
reader.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    process.stderr.write(`invalid json: ${trimmed.slice(0, 80)}\n`)
    return
  }
  try {
    handleMessage(message)
  } catch (error) {
    process.stderr.write(`handler error: ${error instanceof Error ? error.message : String(error)}\n`)
  }
})
