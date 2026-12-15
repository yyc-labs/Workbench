import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createMcpDispatcher, BROWSER_MCP_SERVER_NAME } = loadTsModule('src/core/electron/main/agent-runtime/browser-mcp/protocol.ts')
const { createBrowserMcpServer } = loadTsModule('src/core/electron/main/agent-runtime/browser-mcp/server.ts')
const { buildAcpPromptBlocks } = loadTsModule('src/core/electron/main/agent-runtime/connection/acp/prompt-blocks.ts')

function headersOf(entry) {
  return Object.fromEntries(entry.headers.map((header) => [header.name, header.value]))
}

test('prompt blocks: 文件附件拼成路径提示，图片按能力门控', () => {
  const input = {
    text: '这个文件是干啥的',
    operationId: 'op-1',
    files: [
      { id: 'f1', name: '_clean-registry.cjs', path: 'D:/proj/_clean-registry.cjs', relativePath: '_clean-registry.cjs' },
      { id: 'f2', name: 'docs', path: 'D:/proj/docs/', relativePath: 'docs', kind: 'directory' },
    ],
    attachments: [{ id: 'a1', name: 'shot.png', mimeType: 'image/png', width: 10, height: 10, dataUrl: 'data:image/png;base64,AAAA' }],
  }
  const supported = buildAcpPromptBlocks(input, { images: true })
  const text = supported
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  assert.match(text, /\[Attached files\]/)
  assert.match(text, /- _clean-registry\.cjs/)
  assert.match(text, /\[Attached folders\]/)
  assert.match(text, /- docs\//)
  assert.equal(supported.filter((block) => block.type === 'image').length, 1)

  const unsupported = buildAcpPromptBlocks(input, { images: false })
  assert.equal(unsupported.filter((block) => block.type === 'image').length, 0)
  const fallback = unsupported.find((block) => block.type === 'text' && block.text.includes('[Attached images]'))
  assert.ok(fallback)
  assert.match(fallback.text, /shot\.png/)
})

test('McpDispatcher: 通知回 202，工具清单来自 browser_* 注册表', async () => {
  let called = 0
  const dispatcher = createMcpDispatcher(async () => {
    called += 1
    return { ok: true, summary: 'ok' }
  })
  const notification = await dispatcher.dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(notification.status, 202)
  assert.equal(called, 0)

  const listed = await dispatcher.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const names = listed.body.result.tools.map((tool) => tool.name)
  assert.ok(names.includes('browser_navigate'))
  assert.ok(names.every((name) => name.startsWith('browser_')))

  const unknown = await dispatcher.dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_file', arguments: {} } })
  assert.equal(unknown.body.result.isError, true)
  assert.equal(called, 0)
})

test('BrowserMcpServer: token 鉴权、会话上下文注入与图片内容块', async () => {
  const calls = []
  const server = createBrowserMcpServer({
    callTool: async (input) => {
      calls.push(input)
      return {
        ok: true,
        summary: `opened ${input.name}`,
        detail: 'detail line',
        image: { dataUrl: 'data:image/png;base64,BBBB', mimeType: 'image/png', width: 2, height: 2 },
      }
    },
    isEnabled: () => true,
  })
  const entry = await server.issue({ projectId: 'proj-1', projectPath: 'D:/proj', scopeId: 'scope-1' })
  assert.equal(entry.type, 'http')
  assert.equal(entry.name, BROWSER_MCP_SERVER_NAME)
  assert.match(entry.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)

  const auth = headersOf(entry)
  const post = (body, extraHeaders = {}) =>
    fetch(entry.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth, ...extraHeaders },
      body: JSON.stringify(body),
    })

  const unauthorized = await fetch(entry.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  })
  assert.equal(unauthorized.status, 401)

  const initialized = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
  assert.equal(initialized.status, 200)
  const initBody = await initialized.json()
  assert.equal(initBody.result.protocolVersion, '2025-03-26')
  assert.equal(initBody.result.serverInfo.name, BROWSER_MCP_SERVER_NAME)

  const called = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_navigate', arguments: { url: 'https://example.com' } } })
  const calledBody = await called.json()
  assert.equal(calledBody.result.isError, false)
  assert.equal(calledBody.result.content[0].type, 'text')
  assert.match(calledBody.result.content[0].text, /opened browser_navigate/)
  assert.equal(calledBody.result.content[1].type, 'image')
  assert.equal(calledBody.result.content[1].data, 'BBBB')
  assert.deepEqual(calls[0], { projectId: 'proj-1', projectPath: 'D:/proj', scopeId: 'scope-1', name: 'browser_navigate', args: { url: 'https://example.com' } })

  await server.dispose()
})

test('BrowserMcpServer: 浏览器关闭时不发配置', async () => {
  const server = createBrowserMcpServer({ callTool: async () => ({ ok: true, summary: 'ok' }), isEnabled: () => false })
  const entry = await server.issue({ projectId: 'proj-1', projectPath: 'D:/proj', scopeId: 'scope-1' })
  assert.equal(entry, null)
  await server.dispose()
})
