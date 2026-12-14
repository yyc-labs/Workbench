import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { negotiateInitialize, parseInitializeResult, isFallbackEligible, ProtocolNegotiationError, startInitializeExchange, completeInitializeExchange, failInitializeExchange, classifyInitializeExit, ACP_PROTOCOL_V1, ACP_PROTOCOL_V2 } =
  loadTsModule('src/core/electron/main/agent-runtime/connection/protocol-negotiation.ts')

test('parseInitializeResult: v1 / v2 成功', () => {
  assert.equal(parseInitializeResult({ protocolVersion: 1 }, ACP_PROTOCOL_V1).protocolVersion, 'v1')
  const v2 = parseInitializeResult({ protocolVersion: 2, agentCapabilities: { loadSession: true } }, ACP_PROTOCOL_V2)
  assert.equal(v2.protocolVersion, 'v2')
  assert.deepEqual(v2.agentCapabilities, { loadSession: true })
})

test('parseInitializeResult: LowerVersion 归为 unsupported，高于请求归为 invalid', () => {
  assert.throws(
    () => parseInitializeResult({ protocolVersion: 1 }, ACP_PROTOCOL_V2),
    (error) => error instanceof ProtocolNegotiationError && error.kind === 'unsupported-version',
  )
  assert.throws(
    () => parseInitializeResult({ protocolVersion: 2 }, ACP_PROTOCOL_V1),
    (error) => error instanceof ProtocolNegotiationError && error.kind === 'invalid-initialize-response',
  )
  assert.throws(
    () => parseInitializeResult({ protocolVersion: 9 }, ACP_PROTOCOL_V2),
    (error) => error instanceof ProtocolNegotiationError && error.kind === 'invalid-initialize-response',
  )
  assert.throws(
    () => parseInitializeResult(null, ACP_PROTOCOL_V1),
    (error) => error.kind === 'invalid-initialize-response',
  )
})

test('isFallbackEligible: 只有版本类错误允许回退', () => {
  assert.equal(isFallbackEligible({ code: -32022 }), true)
  assert.equal(isFallbackEligible(new ProtocolNegotiationError('invalid-initialize-response', 'x')), true)
  assert.equal(isFallbackEligible(new ProtocolNegotiationError('unsupported-version', 'x')), true)
  assert.equal(isFallbackEligible(new ProtocolNegotiationError('fatal', 'x')), false)
  assert.equal(isFallbackEligible({ code: -32603 }), false)
})

test('negotiateInitialize: 默认只发 v1', async () => {
  const versions = []
  const result = await negotiateInitialize({
    initialize: async (version) => {
      versions.push(version)
      return { protocolVersion: version }
    },
  })
  assert.equal(result.protocolVersion, 'v1')
  assert.deepEqual(versions, [1])
})

test('negotiateInitialize: 开启 v2 时先试 v2，版本不符回退 v1', async () => {
  const versions = []
  const fallbacks = []
  const result = await negotiateInitialize({
    preferV2: true,
    onFallback: (error) => fallbacks.push(error),
    initialize: async (version) => {
      versions.push(version)
      if (version === 2) throw Object.assign(new Error('unsupported'), { code: -32022, data: { supported: [1] } })
      return { protocolVersion: 1 }
    },
  })
  assert.equal(result.protocolVersion, 'v1')
  assert.deepEqual(versions, [2, 1])
  assert.equal(fallbacks.length, 1)
})

test('negotiateInitialize: 非版本错误直接失败，不回退', async () => {
  const versions = []
  await assert.rejects(
    negotiateInitialize({
      preferV2: true,
      initialize: async (version) => {
        versions.push(version)
        throw Object.assign(new Error('internal'), { code: -32603 })
      },
    }),
    (error) => error instanceof ProtocolNegotiationError && error.kind === 'fatal',
  )
  assert.deepEqual(versions, [2])
})

test('negotiateInitialize: v2 响应 LowerVersion 也触发回退', async () => {
  const versions = []
  const result = await negotiateInitialize({
    preferV2: true,
    initialize: async (version) => {
      versions.push(version)
      return { protocolVersion: version === 2 ? 1 : 1 }
    },
  })
  assert.equal(result.protocolVersion, 'v1')
  assert.deepEqual(versions, [2, 1])
})

test('initialize 交换缓存: 进程抢先退出时区分版本不符与未起来', () => {
  assert.equal(classifyInitializeExit(undefined), 'process-exited-before-initialize')

  const exchange = startInitializeExchange(ACP_PROTOCOL_V2)
  assert.equal(classifyInitializeExit(exchange), 'process-exited-before-initialize')

  failInitializeExchange(exchange, { code: -32022, message: 'unsupported' })
  assert.equal(classifyInitializeExit(exchange), 'unsupported-version')

  const invalid = startInitializeExchange(ACP_PROTOCOL_V1)
  completeInitializeExchange(invalid, { protocolVersion: 'oops' })
  assert.equal(classifyInitializeExit(invalid), 'invalid-initialize-response')
})
