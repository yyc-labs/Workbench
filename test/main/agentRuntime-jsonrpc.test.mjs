import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { JsonRpcPeer, JsonRpcError, JSONRPC_METHOD_NOT_FOUND, JSONRPC_TIMEOUT, JSONRPC_CANCELLED } = loadTsModule('src/core/electron/main/agent-runtime/connection/jsonrpc.ts')

function createPeer(options = {}) {
  const outgoing = []
  const logs = []
  const peer = new JsonRpcPeer({
    send: (line) => outgoing.push(JSON.parse(line)),
    onLog: (entry) => logs.push(entry),
    ...options,
  })
  return { peer, outgoing, logs }
}

test('request: 写出发帧，收到响应后 resolve 并记录耗时', async () => {
  const { peer, outgoing, logs } = createPeer()
  const pending = peer.request('session/new', { cwd: 'D:/p' })
  assert.equal(outgoing.length, 1)
  assert.equal(outgoing[0].method, 'session/new')
  assert.equal(outgoing[0].jsonrpc, '2.0')
  const id = outgoing[0].id
  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id, result: { sessionId: 's1' } }))
  assert.deepEqual(await pending, { sessionId: 's1' })
  const responseLog = logs.find((entry) => entry.kind === 'response')
  assert.equal(responseLog.method, 'session/new')
  assert.equal(typeof responseLog.durationMs, 'number')
})

test('response error: 拒绝为 JsonRpcError 并保留错误码', async () => {
  const { peer, outgoing } = createPeer()
  const pending = peer.request('session/load')
  const id = outgoing[0].id
  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32022, message: 'version', data: { supported: [1] } } }))
  await assert.rejects(pending, (error) => {
    assert.ok(error instanceof JsonRpcError)
    assert.equal(error.code, -32022)
    assert.deepEqual(error.data, { supported: [1] })
    return true
  })
})

test('notification: 回调触发并写日志，无 id 不等待响应', () => {
  const received = []
  const { peer } = createPeer({ onNotification: (method, params) => received.push([method, params]) })
  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1' } }))
  assert.deepEqual(received, [['session/update', { sessionId: 's1' }]])
})

test('incoming request: handler 结果与异常分别回写 response / error', async () => {
  const { peer, outgoing } = createPeer({
    onRequest: async (method, params) => {
      if (method === 'fs/read_text_file') return { content: `read:${params.path}` }
      if (method === 'boom') throw new JsonRpcError(-32602, 'bad input')
      return null
    },
  })
  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'fs/read_text_file', params: { path: 'a.ts' } }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(outgoing.at(-1).id, 7)
  assert.deepEqual(outgoing.at(-1).result, { content: 'read:a.ts' })

  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'boom' }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(outgoing.at(-1).error.code, -32602)
})

test('incoming request: 未注册 handler 返回 MethodNotFound', () => {
  const { peer, outgoing } = createPeer()
  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'fs/read_text_file' }))
  assert.equal(outgoing.at(-1).error.code, JSONRPC_METHOD_NOT_FOUND)
})

test('timeout: 超时拒绝为 JSONRPC_TIMEOUT 并清理 pending', async () => {
  const { peer } = createPeer({ requestTimeoutMs: 5 })
  await assert.rejects(peer.request('slow'), (error) => error.code === JSONRPC_TIMEOUT)
  assert.equal(peer.pendingCount, 0)
})

test('cancel: 发送 $/cancel_request 并拒绝本地 Promise', async () => {
  const { peer, outgoing } = createPeer()
  const pending = peer.request('prompt')
  const id = outgoing[0].id
  peer.cancel(id, '用户取消')
  await assert.rejects(pending, (error) => error.code === JSONRPC_CANCELLED)
  const cancelFrame = outgoing.find((frame) => frame.method === '$/cancel_request')
  assert.deepEqual(cancelFrame.params, { requestId: id })
})

test('dispose: 拒绝全部未完成请求，之后不再发送', async () => {
  const { peer, outgoing } = createPeer()
  const pending = peer.request('prompt')
  peer.dispose('连接关闭')
  await assert.rejects(pending, /连接关闭/)
  const count = outgoing.length
  peer.notify('session/cancel')
  assert.equal(outgoing.length, count)
})

test('非法帧: 只上报协议错误，不抛出', () => {
  const errors = []
  const { peer } = createPeer({ onProtocolError: (error) => errors.push(error.message) })
  peer.handleLine('{not json')
  peer.handleLine('[]')
  peer.handleLine(JSON.stringify({ hello: 1 }))
  assert.equal(errors.length, 3)
})
