import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { HostPermissionService } = loadTsModule('src/core/electron/main/agent-runtime/host/permission.ts')
const { HostElicitationService, validateElicitationAnswers } = loadTsModule('src/core/electron/main/agent-runtime/host/elicitation.ts')
const { selectMcpServers, sanitizeMcpServersForLog, mcpServersFingerprint } = loadTsModule('src/core/electron/main/agent-runtime/host/mcp.ts')
const { HOST_METHODS, normalizeHostMethod } = loadTsModule('src/core/electron/main/agent-runtime/host/methods.ts')
const { HostServices } = loadTsModule('src/core/electron/main/agent-runtime/host/index.ts')

const ref = { agentId: 'qodercn', connectionId: 'c1', projectId: 'p1', sessionId: 's1' }
const otherRef = { ...ref, sessionId: 's2' }

function permissionRequest(overrides = {}) {
  return {
    requestId: 'r1',
    sessionRef: ref,
    title: '执行命令',
    toolKind: 'execute',
    options: [
      { optionId: 'once', name: '允许一次', kind: 'allow-once' },
      { optionId: 'always', name: '始终允许', kind: 'allow-always' },
      { optionId: 'reject', name: '拒绝', kind: 'reject-once' },
    ],
    raw: {},
    createdAt: 1,
    ...overrides,
  }
}

test('Permission: 决策幂等缓存，重复 requestId 不再询问', async () => {
  const calls = []
  const service = new HostPermissionService({
    request: async (request) => {
      calls.push(request.requestId)
      return { outcome: 'allow-once', optionId: 'once' }
    },
  })
  const request = permissionRequest()
  assert.deepEqual(await service.handle(request), { outcome: 'allow-once', optionId: 'once' })
  assert.deepEqual(await service.handle(request), { outcome: 'allow-once', optionId: 'once' })
  assert.equal(calls.length, 1)
})

test('Permission: always 只在当前会话记住', async () => {
  const calls = []
  const service = new HostPermissionService({
    request: async () => {
      calls.push('ask')
      return { outcome: 'allow-always', optionId: 'always' }
    },
  })
  await service.handle(permissionRequest())
  assert.equal(service.rememberedSessions, 1)

  const sameSession = await service.handle(permissionRequest({ requestId: 'r2' }))
  assert.deepEqual(sameSession, { outcome: 'allow-always', optionId: 'always' })
  assert.equal(calls.length, 1)

  const otherSession = await service.handle(permissionRequest({ requestId: 'r3', sessionRef: otherRef }))
  assert.deepEqual(otherSession, { outcome: 'allow-always', optionId: 'always' })
  assert.equal(calls.length, 2)

  service.invalidateSession(ref)
  await service.handle(permissionRequest({ requestId: 'r4' }))
  assert.equal(calls.length, 3)
})

test('Permission: 危险动作过滤「始终允许」，且不记住', async () => {
  const calls = []
  const service = new HostPermissionService({
    request: async () => {
      calls.push('ask')
      return { outcome: 'allow-always', optionId: 'always' }
    },
    isDangerous: () => true,
  })
  const request = permissionRequest()
  assert.deepEqual(
    service.visibleOptions(request).map((option) => option.kind),
    ['allow-once', 'reject-once'],
  )
  await service.handle(request)
  await service.handle(permissionRequest({ requestId: 'r2' }))
  assert.equal(calls.length, 2)
  assert.equal(service.rememberedSessions, 0)
})

test('HostServices: visibleOptions 委托权限服务过滤，缺省原样返回', () => {
  const dangerous = new HostServices({ permission: { handle: async () => null, visibleOptions: (request) => request.options.filter((option) => option.kind !== 'allow-always') } })
  assert.deepEqual(
    dangerous.visibleOptions(permissionRequest()).map((option) => option.kind),
    ['allow-once', 'reject-once'],
  )
  const noPermission = new HostServices({})
  assert.deepEqual(
    noPermission.visibleOptions(permissionRequest()).map((option) => option.kind),
    ['allow-once', 'allow-always', 'reject-once'],
  )
})

test('Permission: invalidateSession 清空 remembered 与幂等缓存，同会话重新询问', async () => {
  const calls = []
  const service = new HostPermissionService({
    request: async () => {
      calls.push('ask')
      return { outcome: 'allow-always', optionId: 'always' }
    },
  })
  await service.handle(permissionRequest())
  await service.handle(permissionRequest())
  assert.equal(calls.length, 1)

  service.invalidateSession(ref)
  assert.equal(service.rememberedSessions, 0)
  await service.handle(permissionRequest())
  assert.equal(calls.length, 2)
})

test('Elicitation: 字段类型校验与可选项', () => {
  const request = {
    requestId: 'e1',
    sessionRef: ref,
    mode: 'form',
    message: '补充',
    fields: [
      { name: 'name', required: true, type: 'string' },
      { name: 'theme', required: false, type: 'enum', options: [{ value: 'light' }, { value: 'dark' }] },
      { name: 'fast', required: false, type: 'boolean' },
      { name: 'count', required: false, type: 'number' },
    ],
    raw: {},
    createdAt: 1,
  }
  const valid = validateElicitationAnswers(request, { name: 'x', theme: 'dark', fast: 'true', count: '3' })
  assert.equal(valid.ok, true)
  assert.deepEqual(valid.content, { name: 'x', theme: 'dark', fast: true, count: 3 })

  assert.equal(validateElicitationAnswers(request, {}).ok, false)
  assert.equal(validateElicitationAnswers(request, { name: 'x', theme: 'neon' }).ok, false)
  assert.equal(validateElicitationAnswers(request, { name: 'x', count: 'abc' }).ok, false)
})

test('Elicitation: 表单提交与 URL 打开', async () => {
  const opened = []
  const service = new HostElicitationService({ openUrl: async (url) => (opened.push(url), true) })
  const form = { requestId: 'e1', sessionRef: ref, mode: 'form', message: 'x', fields: [{ name: 'name', required: true, type: 'string' }], raw: {}, createdAt: 1 }
  assert.deepEqual(await service.respond(form, 'accept', { name: 'a' }), { action: 'accept', content: { name: 'a' } })
  assert.deepEqual(await service.respond(form, 'decline'), { action: 'decline' })
  assert.deepEqual(await service.respond(form, 'cancel'), { action: 'cancel' })

  const url = { requestId: 'e2', sessionRef: ref, mode: 'url', message: '登录', url: 'https://example.com', fields: [], raw: {}, createdAt: 1 }
  assert.deepEqual(await service.respond(url, 'accept'), { action: 'accept', content: {} })
  assert.deepEqual(opened, ['https://example.com'])
})

test('MCP: 作用域过滤、日志脱敏与稳定指纹', () => {
  const servers = [
    { id: 'u1', name: 'User', scope: 'user', env: { API_KEY: 'secret' }, url: 'https://x?token=t' },
    { id: 'p1', name: 'P1', scope: 'project', projectId: 'p1', headers: { Authorization: 'Bearer x' } },
    { id: 'p2', name: 'P2', scope: 'project', projectId: 'p2' },
    { id: 'off', name: 'Off', scope: 'user', enabled: false },
  ]
  const selected = selectMcpServers(servers, { projectId: 'p1' })
  assert.deepEqual(
    selected.map((server) => server.id),
    ['u1', 'p1'],
  )

  const sanitized = sanitizeMcpServersForLog(selected)
  assert.equal(sanitized[0].env.API_KEY, '[redacted]')
  assert.equal(sanitized[0].url, 'https://x?token=[redacted]')
  assert.equal(sanitized[1].headers.Authorization, '[redacted]')

  const fingerprint = mcpServersFingerprint(servers)
  assert.equal(fingerprint, mcpServersFingerprint([...servers].reverse()))
})

test('HostServices: 广告不声明 fs / terminal，但实现保留且可分派', async () => {
  const files = new Map([['C:/proj/a.txt', 'hello']])
  const fsService = {
    readTextFile: async ({ path }) => ({ content: files.get(path) }),
    writeTextFile: async () => undefined,
  }
  const services = new HostServices({
    filesystem: fsService,
    permission: { handle: async () => null },
    elicitation: { respond: async () => ({ action: 'cancel' }) },
    mcpServers: () => [],
    projectId: () => 'p1',
  })
  const advertisement = services.advertisement()
  assert.equal(advertisement.filesystem.readTextFile, false)
  assert.equal(advertisement.filesystem.writeTextFile, false)
  assert.equal(advertisement.terminal.create, false)
  assert.equal(advertisement.mcp.forward, true)

  assert.deepEqual(await services.handleRequest('fs/read_text_file', { path: 'C:/proj/a.txt' }), { content: 'hello' })
  await assert.rejects(services.handleRequest('terminal/create', { command: 'x' }), (error) => error.code === -32601)
  await assert.rejects(services.handleRequest('fs/read_text_file', {}), (error) => error.code === -32602)
})

test('Host methods: 常量与官方 schema 一致，release 旧名归一', () => {
  assert.equal(HOST_METHODS.terminalRelease, 'terminal/release')
  assert.equal(normalizeHostMethod('terminal/release_terminal'), HOST_METHODS.terminalRelease)
  assert.equal(normalizeHostMethod(HOST_METHODS.terminalKill), HOST_METHODS.terminalKill)
})

test('HostServices: terminal/release 与旧别名都能释放终端', async () => {
  const released = []
  const terminal = {
    create: async () => ({ terminalId: 't1' }),
    output: () => ({ output: '', truncated: false }),
    waitForExit: async () => ({ exitCode: 0, signal: null }),
    kill: async () => {},
    release: async (terminalId) => {
      released.push(terminalId)
    },
  }
  const services = new HostServices({ terminal })
  assert.equal(await services.handleRequest('terminal/release', { terminalId: 't1' }), null)
  assert.equal(await services.handleRequest('terminal/release_terminal', { terminalId: 't2' }), null)
  assert.deepEqual(released, ['t1', 't2'])
})

test('HostServices: 连接 scope 透传到 fs / terminal 请求', async () => {
  const seen = []
  const services = new HostServices({
    filesystem: {
      readTextFile: async (params) => {
        seen.push(['read', params])
        return { content: '' }
      },
      writeTextFile: async (params) => {
        seen.push(['write', params])
      },
    },
    terminal: {
      create: async (params) => {
        seen.push(['terminal', params])
        return { terminalId: 't1' }
      },
      output: () => ({ output: '', truncated: false }),
      waitForExit: async () => ({ exitCode: 0, signal: null }),
      kill: async () => {},
      release: async () => {},
    },
  })
  const scope = { projectId: 'pusvhe0', cwd: 'C:/repos/zzh/ai4s-frontend' }
  await services.handleRequest('fs/read_text_file', { path: 'C:/repos/zzh/ai4s-frontend/a.txt', sessionId: 'unknown' }, scope)
  await services.handleRequest('fs/write_text_file', { path: 'C:/repos/zzh/ai4s-frontend/a.txt', content: 'x', sessionId: 'unknown' }, scope)
  await services.handleRequest('terminal/create', { command: 'pwd', sessionId: 'unknown' }, scope)
  assert.equal(seen.length, 3)
  assert.equal(seen[0][1].scope, scope)
  assert.equal(seen[0][1].sessionId, 'unknown')
  assert.equal(seen[1][1].scope, scope)
  assert.equal(seen[1][1].sessionId, 'unknown')
  assert.equal(seen[2][1].scope, scope)
  assert.equal(seen[2][1].sessionId, 'unknown')
})
