import assert from 'node:assert/strict'
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const protocol = loadTsModule('packages/remote-protocol/src/index.ts')
const rev = loadTsModule('src/core/electron/main/project-file/remote-files-rev.ts')
const { REMOTE_FILES_BYTES_DEFAULT_CHUNK, REMOTE_FILES_BYTES_MAX_CHUNK, REMOTE_FILES_MAX_BINARY_BYTES, readRemoteFileBytesChunk } = loadTsModule('src/core/electron/main/project-file/remote-files-service.ts')
const { RemoteCommandRouter } = loadTsModule('src/core/electron/main/remote-gateway/router/remote-command-router.ts')
const { FileSubscriptionService, MAX_REMOTE_FILE_DIRS, MAX_REMOTE_FILE_FILES } = loadTsModule('src/core/electron/main/remote-gateway/files/file-subscription-service.ts')
const { projectIdOfPath } = loadTsModule('src/core/electron/main/remote-gateway/files/project-path-lookup.ts')

function makeHarness(options = {}) {
  const watchCalls = []
  const trackCalls = []
  const untrackCalls = []
  const sent = []
  const connections = new Map()
  const manager = {
    find: (connectionId) => connections.get(connectionId),
    sendTo: (connection, event, data, scope) => sent.push({ connectionId: connection.id, event, data, scope }),
  }
  const projectPath = options.projectPath ?? join(tmpdir(), 'remote-files-project')
  const projectPaths = options.projectPaths ?? [projectPath]
  const projectId = projectIdOfPath(projectPath)
  const service = new FileSubscriptionService({
    loadConfig: () => ({
      projects: projectPaths.map((path) => ({ path })),
      remoteGateway: { filesPush: options.filesPush ?? 'on' },
    }),
    getConnections: () => manager,
    watchPort: {
      watch: (path, source) => watchCalls.push({ kind: 'watch', path, source }),
      unwatch: (path, source) => watchCalls.push({ kind: 'unwatch', path, source }),
      trackFiles: (path, files) => trackCalls.push({ path, files }),
      untrackFiles: (path, files) => untrackCalls.push({ path, files }),
    },
    dirtyMergeMs: 5,
  })
  const connect = (id) => {
    const connection = { id }
    connections.set(id, connection)
    return connection
  }
  return { service, projectPath, projectId, watchCalls, trackCalls, untrackCalls, sent, connect }
}

async function flush(times = 3) {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 10))
}

test('file browse methods and events are declared with their own scope', () => {
  assert.equal(protocol.REMOTE_SCOPES.includes('project:files:read'), true)
  // 源码敏感度高于项目元数据：默认授权集合里刻意不含它。
  assert.equal(protocol.DEFAULT_REMOTE_SCOPES.includes('project:files:read'), false)

  for (const method of ['project.files.list', 'project.files.read', 'project.files.subscribe', 'project.files.unsubscribe']) {
    assert.equal(protocol.REMOTE_METHODS.includes(method), true, `${method} should be a remote method`)
    assert.equal(protocol.METHOD_SCOPE[method], 'project:files:read')
  }
  assert.equal(protocol.MUTATING_METHODS.includes('project.files.subscribe'), false)
  assert.equal(protocol.MUTATING_METHODS.includes('project.files.unsubscribe'), false)

  assert.equal(protocol.EVENT_SCOPE['files.dirty'], 'project:files:read')
  assert.equal(protocol.EVENT_SCOPE['files.changed'], 'project:files:read')
})

test('file params schemas are strict and keep pagination inside the frame budget', () => {
  const list = protocol.METHOD_PARAMS_SCHEMAS['project.files.list']
  assert.equal(list.safeParse({ projectId: 'p' }).success, true)
  assert.equal(list.safeParse({ projectId: 'p', dir: null }).success, true)
  assert.equal(list.safeParse({ projectId: 'p', dir: 'src/lib' }).success, true)
  assert.equal(list.safeParse({ projectId: 'p', extra: 1 }).success, false)

  const read = protocol.METHOD_PARAMS_SCHEMAS['project.files.read']
  assert.equal(read.safeParse({ projectId: 'p', path: 'src/a.ts' }).success, true)
  assert.equal(read.safeParse({ projectId: 'p', path: 'src/a.ts', offset: 0, maxChars: 24_000 }).success, true)
  // 单帧 64KB：48K 字符已到上限，再多就必须靠 offset 续拉。
  assert.equal(read.safeParse({ projectId: 'p', path: 'src/a.ts', maxChars: 49 * 1024 }).success, false)
  assert.equal(read.safeParse({ projectId: 'p', path: 'src/a.ts', offset: -1 }).success, false)

  const subscribe = protocol.METHOD_PARAMS_SCHEMAS['project.files.subscribe']
  assert.equal(subscribe.safeParse({ projectId: 'p', dirs: ['src'], files: ['src/a.ts'] }).success, true)
  assert.equal(subscribe.safeParse({ projectId: 'p', dirs: ['src'], extra: true }).success, false)
})

test('directory and file rev are stable, order independent and content sensitive', () => {
  const a = { name: 'a.ts', relativePath: 'src/a.ts', kind: 'file' }
  const b = { name: 'b', relativePath: 'src/b', kind: 'directory' }
  const rev1 = rev.remoteDirectoryRev([a, b])
  assert.equal(rev, rev)
  assert.equal(rev1, rev.remoteDirectoryRev([b, a]))
  assert.equal(rev1.length, 16)
  assert.notEqual(rev1, rev.remoteDirectoryRev([a]))
  // 同一个名字换类型（文件变目录）必须换指纹。
  assert.notEqual(rev1, rev.remoteDirectoryRev([{ ...a, kind: 'directory' }, b]))
  // 排除占位节点与普通节点不可等价。
  assert.notEqual(rev1, rev.remoteDirectoryRev([{ ...a, isExcluded: true }, b]))
  assert.equal(rev.remoteFileRev(1000.9, 12), '1000:12')
  assert.notEqual(rev.remoteFileRev(1000, 12), rev.remoteFileRev(1000, 13))
})

test('subscribe is idempotent per project and drives the watcher once', () => {
  const harness = makeHarness()
  const connection = harness.connect('c1')

  const first = harness.service.subscribe(connection, { projectId: harness.projectId, dirs: ['', 'src'], files: ['src/a.ts'] })
  assert.deepEqual(first.accepted.dirs.sort(), ['', 'src'])
  assert.equal(first.rejected.length, 0)
  assert.deepEqual(
    harness.watchCalls.map((call) => call.kind),
    ['watch'],
  )
  assert.equal(harness.watchCalls[0].source, 'remote')
  assert.deepEqual(harness.trackCalls[0].files, ['src/a.ts'])

  // replace 语义：重复订阅不该再挂一次 watcher，也不该重复 track 同一个文件。
  harness.service.subscribe(connection, { projectId: harness.projectId, dirs: ['src'], files: ['src/a.ts'] })
  assert.equal(harness.watchCalls.length, 1)
  assert.equal(harness.trackCalls.length, 1)

  // 退掉的文件要 untrack（否则桌面 watcher 会一直为它发内容事件）。
  harness.service.subscribe(connection, { projectId: harness.projectId, dirs: ['src'], files: [] })
  assert.deepEqual(harness.untrackCalls[0].files, ['src/a.ts'])
})

test('subscribe caps the viewport and reports overflow instead of fanning out', () => {
  const harness = makeHarness()
  const connection = harness.connect('c1')
  const dirs = Array.from({ length: MAX_REMOTE_FILE_DIRS + 5 }, (_, index) => `src/d${index}`)
  const files = Array.from({ length: MAX_REMOTE_FILE_FILES + 2 }, (_, index) => `src/f${index}.ts`)
  const result = harness.service.subscribe(connection, { projectId: harness.projectId, dirs, files })
  assert.equal(result.accepted.dirs.length, MAX_REMOTE_FILE_DIRS)
  assert.equal(result.accepted.files.length, MAX_REMOTE_FILE_FILES)
  assert.equal(result.rejected.length, 5 + 2)
  assert.deepEqual(result.remaining, { dirs: 0, files: 0 })
})

test('dirty events are filtered to the viewport and merged inside the window', async () => {
  const harness = makeHarness()
  const connection = harness.connect('c1')
  harness.service.subscribe(connection, { projectId: harness.projectId, dirs: ['', 'src'], files: [] })

  // 连续突发（build / git checkout）应当被合并成一条，且只带命中的目录。
  harness.service.onProjectTreeChanged({ projectPath: harness.projectPath, rootChanged: false, directories: ['src'] })
  harness.service.onProjectTreeChanged({ projectPath: harness.projectPath, rootChanged: false, directories: ['src'] })
  harness.service.onProjectTreeChanged({ projectPath: harness.projectPath, rootChanged: false, directories: ['src/deep/not-expanded'] })
  await flush()

  const dirty = harness.sent.filter((entry) => entry.event === 'files.dirty')
  assert.equal(dirty.length, 1)
  assert.deepEqual(dirty[0].data.dirs, ['src'])
  assert.equal(dirty[0].data.rootChanged, false)
  assert.equal(dirty[0].data.dropped, 0)
  assert.equal(dirty[0].scope, 'project:files:read')
})

test('oversized dirty bursts collapse into a full invalidation', async () => {
  const harness = makeHarness()
  const connection = harness.connect('c1')
  const dirs = Array.from({ length: 70 }, (_, index) => `d${index}`)
  harness.service.subscribe(connection, { projectId: harness.projectId, dirs, files: [] })
  harness.service.onProjectTreeChanged({ projectPath: harness.projectPath, rootChanged: false, directories: dirs })
  await flush()

  const dirty = harness.sent.filter((entry) => entry.event === 'files.dirty')
  assert.equal(dirty.length, 1)
  assert.deepEqual(dirty[0].data.dirs, [])
  assert.equal(dirty[0].data.rootChanged, true)
  assert.equal(dirty[0].data.dropped, 70)
})

test('files.changed only reaches connections that preview that file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'remote-files-'))
  try {
    const projectPath = join(dir, 'project')
    await writeFile(join(dir, 'ignore.txt'), 'x')
    const harness = makeHarness({ projectPath })
    const watcher = harness.connect('c1')
    const other = harness.connect('c2')
    harness.service.subscribe(watcher, { projectId: harness.projectId, dirs: [], files: ['src/a.ts'] })
    harness.service.subscribe(other, { projectId: harness.projectId, dirs: [], files: ['src/b.ts'] })

    await harness.service.onProjectFileExternalChange({ projectPath: harness.projectPath, relativePath: 'src/a.ts' })
    const changed = harness.sent.filter((entry) => entry.event === 'files.changed')
    assert.equal(changed.length, 1)
    assert.equal(changed[0].connectionId, 'c1')
    assert.equal(changed[0].data.path, 'src/a.ts')
    // 文件不存在（事件与 stat 之间被删）时用 gone 让客户端丢缓存，而不是留 stale 副本。
    assert.equal(changed[0].data.rev, 'gone')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('push modes gate events but keep subscriptions usable', async () => {
  const offHarness = makeHarness({ filesPush: 'off' })
  const offConnection = offHarness.connect('c1')
  offHarness.service.subscribe(offConnection, { projectId: offHarness.projectId, dirs: ['src'], files: [] })
  offHarness.service.onProjectTreeChanged({ projectPath: offHarness.projectPath, rootChanged: false, directories: ['src'] })
  await flush()
  assert.equal(offHarness.sent.length, 0)

  // auto：WSL UNC 项目默认不推（后台触碰 \\wsl.localhost 会冷启动发行版）。
  const wslPath = '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj'
  const autoHarness = makeHarness({ filesPush: 'auto', projectPath: wslPath })
  const autoConnection = autoHarness.connect('c1')
  autoHarness.service.subscribe(autoConnection, { projectId: autoHarness.projectId, dirs: ['src'], files: [] })
  autoHarness.service.onProjectTreeChanged({ projectPath: wslPath, rootChanged: false, directories: ['src'] })
  await flush()
  assert.equal(autoHarness.sent.length, 0)
})

test('release drops subscriptions and watcher references', () => {
  const harness = makeHarness()
  const connection = harness.connect('c1')
  harness.service.subscribe(connection, { projectId: harness.projectId, dirs: ['src'], files: ['src/a.ts'] })
  harness.service.release('c1')
  assert.deepEqual(harness.untrackCalls[0].files, ['src/a.ts'])
  assert.deepEqual(
    harness.watchCalls.filter((call) => call.kind === 'unwatch').map((call) => call.source),
    ['remote'],
  )
  // 已释放的连接不再产生下行。
  harness.service.onProjectTreeChanged({ projectPath: harness.projectPath, rootChanged: false, directories: ['src'] })
  return flush().then(() => assert.equal(harness.sent.length, 0))
})

test('connection close semantics: switching project replaces the previous subscription', () => {
  const second = join(tmpdir(), 'remote-files-project-2')
  const harness = makeHarness({ projectPaths: [join(tmpdir(), 'remote-files-project'), second] })
  const connection = harness.connect('c1')
  harness.service.subscribe(connection, { projectId: harness.projectId, dirs: ['src'], files: ['src/a.ts'] })

  const nextProjectId = projectIdOfPath(second)
  harness.service.subscribe(connection, { projectId: nextProjectId, dirs: [''], files: [] })
  // 换项目：旧项目要退订（untrack + unwatch），新项目重新挂。
  assert.deepEqual(harness.untrackCalls[0].files, ['src/a.ts'])
  assert.deepEqual(
    harness.watchCalls.map((call) => `${call.kind}:${call.path}`),
    [`watch:${harness.projectPath}`, `unwatch:${harness.projectPath}`, `watch:${second}`],
  )
})
function bufferOfPattern(length) {
  // 含 0x00 / 0xFF / 非 UTF-8 序列：文本通道会把这些字节弄坏，二进制通道必须原样往返。
  return Buffer.from(Array.from({ length }, (_, index) => (index * 37 + 255) % 256))
}

async function withTempProject(run) {
  const dir = await mkdtemp(join(tmpdir(), 'remote-bytes-'))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('binary chunks reassemble the original non-UTF-8 bytes and stop at the end', async () => {
  await withTempProject(async (projectPath) => {
    const original = bufferOfPattern(900)
    await writeFile(join(projectPath, 'logo.png'), original)

    const first = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'logo.png', maxBytes: 512 })
    assert.equal(first.kind, 'image')
    assert.equal(first.mimeType, 'image/png')
    assert.equal(first.encoding, 'base64')
    assert.equal(first.path, 'logo.png')
    assert.equal(first.size, original.length)
    assert.equal(first.offset, 0)
    assert.equal(first.nextOffset, 512)
    assert.equal(first.unsupportedReason, undefined)
    assert.equal(Buffer.from(first.data, 'base64').length, 512)
    // rev 与文本预览同口径（mtime:size），手机端换文件时靠它丢缓存。
    assert.equal(first.rev, rev.remoteFileRev(first.mtimeMs, original.length))

    const second = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'logo.png', offset: first.nextOffset, maxBytes: 512 })
    assert.equal(second.offset, 512)
    assert.equal(second.nextOffset, null)
    assert.deepEqual(Buffer.concat([Buffer.from(first.data, 'base64'), Buffer.from(second.data, 'base64')]), original)

    // offset 已到末尾：不报错，回空块让客户端的循环自然结束。
    const tail = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'logo.png', offset: original.length })
    assert.equal(tail.offset, original.length)
    assert.equal(tail.data, '')
    assert.equal(tail.nextOffset, null)
  })
})

test('binary chunk size is clamped into the frame budget instead of erroring', async () => {
  await withTempProject(async (projectPath) => {
    const original = bufferOfPattern(64 * 1024)
    await writeFile(join(projectPath, 'big.png'), original)

    // 客户端要多：服务端 clamp 到 32K，不报错。
    const huge = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'big.png', maxBytes: 1024 * 1024 })
    assert.equal(huge.unsupportedReason, undefined)
    assert.equal(Buffer.from(huge.data, 'base64').length, REMOTE_FILES_BYTES_MAX_CHUNK)
    assert.equal(huge.nextOffset, REMOTE_FILES_BYTES_MAX_CHUNK)
    // 单帧预算：base64 膨胀 4/3 后仍要落在 64KB 以内（其余留给信封）。
    assert.ok(Buffer.byteLength(JSON.stringify(huge)) < protocol.MAX_FRAME_BYTES)

    // 不传 maxBytes 用默认块（默认值必须 ≤ 上限）。
    const defaults = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'big.png' })
    assert.equal(Buffer.from(defaults.data, 'base64').length, REMOTE_FILES_BYTES_DEFAULT_CHUNK)
    assert.ok(REMOTE_FILES_BYTES_DEFAULT_CHUNK <= REMOTE_FILES_BYTES_MAX_CHUNK)

    // 客户端要得太小：抬到 256 下限，仍然不报错。
    const tiny = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'big.png', maxBytes: 8 })
    assert.equal(Buffer.from(tiny.data, 'base64').length, 256)
  })
})

test('binary channel refuses text and other preview kinds with an explicit reason', async () => {
  await withTempProject(async (projectPath) => {
    await mkdir(join(projectPath, 'src'))
    await writeFile(join(projectPath, 'src/a.ts'), 'export const a = 1\n')

    const text = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'src/a.ts' })
    assert.equal(text.kind, 'text')
    assert.equal(text.unsupportedReason, 'unsupported-kind')
    assert.equal(text.data, '')
    assert.equal(text.nextOffset, null)

    // docx 虽然也是二进制，但远程走的是桌面渲染路径，不在本通道范围内。
    await writeFile(join(projectPath, 'report.docx'), bufferOfPattern(64))
    const docx = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'report.docx' })
    assert.equal(docx.unsupportedReason, 'unsupported-kind')
  })
})

test('files above the 8MB cap report size-limit instead of streaming', async () => {
  await withTempProject(async (projectPath) => {
    // 用 truncate 做稀疏文件：只设长度，不落 8MB 真实数据。
    const handle = await open(join(projectPath, 'huge.png'), 'w')
    try {
      await handle.truncate(REMOTE_FILES_MAX_BINARY_BYTES + 1)
    } finally {
      await handle.close()
    }

    const result = await readRemoteFileBytesChunk({ projectId: 'p1', projectPath, path: 'huge.png' })
    assert.equal(result.size, REMOTE_FILES_MAX_BINARY_BYTES + 1)
    assert.equal(result.unsupportedReason, 'size-limit')
    assert.equal(result.data, '')
    assert.equal(result.nextOffset, null)
  })
})

test('binary read reuses the file-read scope and keeps params strict', () => {
  assert.equal(protocol.REMOTE_METHODS.includes('project.files.readBytes'), true)
  // 与 project.files.read 同 scope：已配对设备不需要重新授权。
  assert.equal(protocol.METHOD_SCOPE['project.files.readBytes'], 'project:files:read')
  assert.equal(protocol.MUTATING_METHODS.includes('project.files.readBytes'), false)

  const params = protocol.METHOD_PARAMS_SCHEMAS['project.files.readBytes']
  assert.equal(params.safeParse({ projectId: 'p', path: 'a.png' }).success, true)
  assert.equal(params.safeParse({ projectId: 'p', path: 'a.png', offset: 0, maxBytes: 24_000 }).success, true)
  // 上限由服务端 clamp，schema 不设最大值（客户端报大值不当作参数错误）。
  assert.equal(params.safeParse({ projectId: 'p', path: 'a.png', maxBytes: 1024 * 1024 }).success, true)
  assert.equal(params.safeParse({ projectId: 'p', path: 'a.png', maxBytes: 128 }).success, false)
  assert.equal(params.safeParse({ projectId: 'p', path: 'a.png', offset: -1 }).success, false)
  assert.equal(params.safeParse({ projectId: 'p', path: 'a.png', extra: true }).success, false)

  // 结果形状：手机端靠 offset/nextOffset 拼块，encoding 固定 base64。
  const okResult = {
    projectId: 'p',
    path: 'a.png',
    rev: '1000:12',
    mtimeMs: 1000,
    size: 12,
    kind: 'image',
    mimeType: 'image/png',
    encoding: 'base64',
    offset: 0,
    data: 'AAAA',
    nextOffset: null,
  }
  assert.equal(protocol.fileBytesResultSchema.safeParse(okResult).success, true)
  assert.equal(protocol.fileBytesResultSchema.safeParse({ ...okResult, encoding: 'utf8' }).success, false)
  assert.equal(protocol.fileBytesResultSchema.safeParse({ ...okResult, unsupportedReason: 'unsupported-kind' }).success, true)
})

function fakeFileConnection(scopes) {
  return {
    deviceId: 'dev-1',
    scopes: [...scopes],
    inflight: 0,
    responses: [],
    get isAuthenticated() {
      return true
    },
    sendResponse(requestId, ok, payload) {
      this.responses.push({ requestId, ok, ...payload })
    },
    hasScope(scope) {
      return this.scopes.includes(scope)
    },
  }
}

function makeFileRouter(projectPath) {
  return new RemoteCommandRouter(
    {
      approvals: { list: () => [], respond: () => true },
      localAgent: {},
      loadConfig: () => ({ projects: [{ path: projectPath }] }),
      hostId: 'host-1',
      appVersion: 'test',
      journal: { get: () => undefined },
      bridge: { streamId: 's', replayAfter: () => [] },
      now: () => 1,
      log() {},
    },
    () => 0,
  )
}

test('router serves binary chunks and denies devices without the file scope', async () => {
  await withTempProject(async (projectPath) => {
    const original = bufferOfPattern(1024)
    await writeFile(join(projectPath, 'shot.png'), original)
    const router = makeFileRouter(projectPath)
    const projectId = projectIdOfPath(projectPath)

    const allowed = fakeFileConnection(['project:files:read'])
    await router.handle(allowed, { type: 'request', requestId: 'b1', seq: 1, method: 'project.files.readBytes', params: { projectId, path: 'shot.png' } })
    const ok = allowed.responses.at(-1)
    assert.equal(ok.ok, true)
    assert.equal(ok.data.offset, 0)
    assert.equal(ok.data.nextOffset, null)
    assert.deepEqual(Buffer.from(ok.data.data, 'base64'), original)

    // 无 scope 设备：拒绝且不带正文。
    const denied = fakeFileConnection([])
    await router.handle(denied, { type: 'request', requestId: 'b2', seq: 1, method: 'project.files.readBytes', params: { projectId, path: 'shot.png' } })
    assert.equal(denied.responses.at(-1).ok, false)
    assert.equal(denied.responses.at(-1).error.code, 'PERMISSION_DENIED')
    assert.equal(denied.responses.at(-1).data, undefined)

    // 未知项目：控制器在进入读盘前就抛 NOT_FOUND（与 project.files.read 同一行为）。
    const missing = fakeFileConnection(['project:files:read'])
    await assert.rejects(
      () => router.handle(missing, { type: 'request', requestId: 'b3', seq: 1, method: 'project.files.readBytes', params: { projectId: 'nope', path: 'shot.png' } }),
      (error) => error.code === 'NOT_FOUND',
    )
    assert.equal(missing.responses.length, 0)

    // 越出项目根的路径：服务层 realpath + 根内校验拦下，错误经 toRemoteError 映射后抛出。
    const traversal = fakeFileConnection(['project:files:read'])
    await assert.rejects(
      () => router.handle(traversal, { type: 'request', requestId: 'b4', seq: 1, method: 'project.files.readBytes', params: { projectId, path: '../escape.png' } }),
      (error) => ['NOT_FOUND', 'INVALID_PARAMS'].includes(error.code),
    )
    assert.equal(traversal.responses.length, 0)
  })
})
