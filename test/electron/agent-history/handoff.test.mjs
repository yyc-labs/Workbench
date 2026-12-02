import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../../helpers/load-ts-module.mjs'

const mod = loadTsModule('src/core/electron/main/agent-history/handoff/handoff-service.ts')

const projectPath = 'D:/work/app'
const projectId = 'proj-x'

function makeService(overrides = {}) {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-history-handoff-'))
  const cache = {
    listByProject: (pid) => [
      {
        providerId: 'claude',
        sessionKey: 'key-1',
        updatedAt: '2026-10-27T10:00:00.000Z',
        title: '源会话',
        dataJson: JSON.stringify({
          sessionKey: 'key-1',
          agent: 'claude',
          updatedAt: '2026-10-27T10:00:00.000Z',
          title: '源会话标题',
          messageCount: 3,
          ...overrides.viewExtra,
          previewMessages: overrides.previewMessages ?? [
            { role: 'user', text: '第一条消息内容' },
            { role: 'assistant', text: '回复内容' },
          ],
        }),
        filePath: overrides.sourceFilePath ?? join(projectPath, 'a.jsonl'),
        mtimeMs: 1,
        sizeBytes: 1,
        parserVersion: 1,
        byteOffset: 1,
        prefixHash: null,
        scannedAt: '2026-10-27T10:00:00.000Z',
      },
    ],
  }
  const svc = mod.createAgentHistoryHandoffService({
    loadConfig: () => ({ projects: [{ path: projectPath }] }),
    cache,
    getStorageDir: () => storageDir,
    canTargetRead: overrides.canTargetRead ?? (() => true),
    readOpeningUserMessage: overrides.readOpeningUserMessage,
    readFullTranscript: overrides.readFullTranscript,
    startTargetRuntime: overrides.startTargetRuntime,
    canAutoLaunch: overrides.canAutoLaunch,
  })
  return { svc, storageDir }
}

const createArgs = {
  sourceProjectId: projectId,
  sourceSessionKey: 'key-1',
  targetAgent: 'codex',
  targetProjectId: projectId,
  mode: 'focused',
}

test('handoff: focused package built, delivered, confirmed (user action)', async () => {
  const { svc, storageDir } = makeService()
  const result = await svc.create(createArgs)
  assert.ok(result.ok)
  if (!result.ok) return
  // No startTargetRuntime in this fixture → manual delivery awaiting user load.
  assert.equal(result.record.status, 'pending')
  assert.equal(result.record.mechanism, 'manual')
  assert.ok(existsSync(result.record.packagePath))
  // Package content: digest with preview + note; NOT the raw file path dump.
  const body = await import('node:fs').then((fs) => fs.readFileSync(result.record.packagePath, 'utf8'))
  assert.ok(body.includes('第一条消息内容'))
  assert.ok(body.includes('Handoff context'))

  const list = svc.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].status, 'pending')

  // User confirms load → confirmed.
  const confirmed = svc.confirm(result.record.id, true)
  assert.equal(confirmed?.status, 'confirmed')
  void storageDir
})

test('handoff: full transcript variant writes every message into the package', async () => {
  const { svc } = makeService({
    readFullTranscript: async () => ({
      messages: [
        { role: 'user', text: '完整第一问', timestamp: '2026-10-27T10:00:00.000Z' },
        { role: 'assistant', text: '完整第一答', timestamp: null },
      ],
      truncated: true,
    }),
  })
  const result = await svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(result.ok)
  if (!result.ok) return
  const body = readFileSync(result.record.packagePath, 'utf8')
  assert.ok(body.includes('# Handoff context (full transcript)'))
  assert.ok(body.includes('## Full transcript'))
  assert.ok(body.includes('完整第一问'))
  assert.ok(body.includes('完整第一答'))
  assert.ok(body.includes('Earlier messages omitted'))
  // 全文包与摘要包内容不同 → 记录 id 也不同。
  const digest = await svc.create({ ...createArgs, manual: true })
  assert.ok(digest.ok)
  if (!digest.ok) return
  assert.notEqual(digest.record.id, result.record.id)
})

test('handoff: full transcript falls back to digest when the provider cannot read it', async () => {
  const { svc } = makeService({ readFullTranscript: async () => null })
  const result = await svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(result.ok)
  if (!result.ok) return
  const body = readFileSync(result.record.packagePath, 'utf8')
  assert.ok(body.includes('fell back to the recent digest'))
  assert.ok(body.includes('第一条消息内容'))
})

test('handoff: full mode with unreachable source degrades the mechanism (no dead path)', async () => {
  const { svc } = makeService({ canTargetRead: () => false })
  const result = await svc.create({ ...createArgs, mode: 'full' })
  assert.ok(result.ok)
  if (!result.ok) return
  // Cross-environment unreachable → mechanism downgrades to manual (inline digest, not a bare path).
  assert.equal(result.record.mechanism, 'manual')
})

test('handoff: missing source session rejected', async () => {
  const { svc } = makeService()
  const result = await svc.create({ ...createArgs, sourceSessionKey: 'nope' })
  assert.deepEqual(result, { ok: false, reason: 'SESSION_NOT_FOUND' })
})

test('handoff: unverifiable stays pending (delivered ≠ loaded, D11)', async () => {
  const { svc } = makeService()
  const result = await svc.create(createArgs)
  if (!result.ok) return
  // confirm(loaded=false) keeps it awaiting confirmation rather than failing the record.
  const rolled = svc.confirm(result.record.id, false)
  assert.ok(rolled?.status === 'delivered' || rolled?.status === 'pending')
})

test('handoff: idempotency — unchanged re-clicks reuse the same record and file', async () => {
  const launches = []
  const { svc } = makeService({
    canTargetRead: () => true,
  })
  // startTargetRuntime 注入：makeService 未含该 deps——直接重建一个带启动回调的服务
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-history-handoff-idem-'))
  const cache = {
    listByProject: () => [
      {
        providerId: 'claude',
        sessionKey: 'key-1',
        updatedAt: '2026-10-27T10:00:00.000Z',
        title: '源会话',
        dataJson: JSON.stringify({ sessionKey: 'key-1', agent: 'claude', updatedAt: '2026-10-27T10:00:00.000Z', title: '源会话标题', messageCount: 1, previewMessages: [{ role: 'user', text: '内容' }] }),
        filePath: join(projectPath, 'a.jsonl'),
        mtimeMs: 1,
        sizeBytes: 1,
        parserVersion: 1,
        byteOffset: 1,
        prefixHash: null,
        scannedAt: '2026-10-27T10:00:00.000Z',
      },
    ],
  }
  const svc2 = mod.createAgentHistoryHandoffService({
    loadConfig: () => ({ projects: [{ path: projectPath }] }),
    cache,
    getStorageDir: () => storageDir,
    canTargetRead: () => true,
    startTargetRuntime: async (input) => {
      launches.push(input)
      return true
    },
  })

  const r1 = await svc2.create({ ...createArgs, sourceProjectId: 'proj-x' })
  const r2 = await svc2.create({ ...createArgs, sourceProjectId: 'proj-x' })
  const r3 = await svc2.create({ ...createArgs, sourceProjectId: 'proj-x' })
  assert.ok(r1.ok && r2.ok && r3.ok)
  assert.equal(r1.record.id, r2.record.id)
  assert.equal(r2.record.id, r3.record.id)
  // One launch, one package file, one record — not three.
  assert.equal(launches.length, 1)
  const handoffDir = join(storageDir, 'agent-history', 'handoff')
  const mdFiles = readdirSync(handoffDir).filter((f) => f.endsWith('.md'))
  assert.equal(mdFiles.length, 1)
  assert.equal(svc2.list().length, 1)
})

test('handoff: auto-approve reaches the launch and is remembered, ask/auto are distinct records', async () => {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-history-handoff-auto-'))
  const launches = []
  const cache = {
    listByProject: () => [
      {
        providerId: 'claude',
        sessionKey: 'key-1',
        updatedAt: '2026-10-27T10:00:00.000Z',
        title: '源会话',
        dataJson: JSON.stringify({ sessionKey: 'key-1', agent: 'claude', updatedAt: '2026-10-27T10:00:00.000Z', title: '源会话标题', messageCount: 1, previewMessages: [{ role: 'user', text: '内容' }] }),
        filePath: join(projectPath, 'a.jsonl'),
        mtimeMs: 1,
        sizeBytes: 1,
        parserVersion: 1,
        byteOffset: 1,
        prefixHash: null,
        scannedAt: '2026-10-27T10:00:00.000Z',
      },
    ],
  }
  const svc = mod.createAgentHistoryHandoffService({
    loadConfig: () => ({ projects: [{ path: projectPath }] }),
    cache,
    getStorageDir: () => storageDir,
    canTargetRead: () => true,
    startTargetRuntime: async (input) => {
      launches.push(input)
      return true
    },
  })

  const ask = await svc.create({ ...createArgs, sourceProjectId: 'proj-x' })
  const auto = await svc.create({ ...createArgs, sourceProjectId: 'proj-x', autoApprove: true, note: '直接开工' })
  assert.ok(ask.ok && auto.ok)
  // 勾选状态必须进到启动入参，否则弹窗里的开关是假的。
  assert.equal(launches[0].autoApprove, false)
  assert.equal(launches[1].autoApprove, true)
  // 行首锚点带记录 id：目标会话被扫描出来后，dispatch-match 才认得回这条转交。
  assert.ok(launches[0].initialPrompt.startsWith(`[#${ask.record.id}] `))
  // 幂等 hash 含勾选状态：换档 = 新记录，而不是复用旧的静默不启动。
  assert.notEqual(ask.record.id, auto.record.id)
  assert.equal(ask.record.autoApprove, false)
  // 落库读回（重启后列表仍看得到勾选与备注）。
  const stored = svc.list().find((item) => item.id === auto.record.id)
  assert.equal(stored?.autoApprove, true)
  assert.equal(stored?.note, '直接开工')
})

test('handoff: changed content (new preview) produces a NEW record', async () => {
  const storageDir = mkdtempSync(join(tmpdir(), 'agent-history-handoff-chg-'))
  let previewText = '第一版内容'
  const cache = {
    listByProject: () => [
      {
        providerId: 'claude',
        sessionKey: 'key-1',
        updatedAt: '2026-10-27T10:00:00.000Z',
        title: '源会话',
        dataJson: JSON.stringify({ sessionKey: 'key-1', agent: 'claude', updatedAt: '2026-10-27T10:00:00.000Z', title: '源会话标题', messageCount: 1, previewMessages: [{ role: 'user', text: previewText }] }),
        filePath: join(projectPath, 'a.jsonl'),
        mtimeMs: 1,
        sizeBytes: 1,
        parserVersion: 1,
        byteOffset: 1,
        prefixHash: null,
        scannedAt: '2026-10-27T10:00:00.000Z',
      },
    ],
  }
  const svc = mod.createAgentHistoryHandoffService({
    loadConfig: () => ({ projects: [{ path: projectPath }] }),
    cache,
    getStorageDir: () => storageDir,
    canTargetRead: () => true,
    startTargetRuntime: async () => true,
  })
  const r1 = await svc.create({ ...createArgs, sourceProjectId: 'proj-x' })
  previewText = '第二版内容（会话有新消息）'
  const r2 = await svc.create({ ...createArgs, sourceProjectId: 'proj-x' })
  assert.ok(r1.ok && r2.ok)
  assert.notEqual(r1.record.id, r2.record.id, 'changed content → new id/record')
})

const readPackage = async (result) => (await import('node:fs')).promises.readFile(result.record.packagePath, 'utf8')

test('handoff: 原始诉求从全文取，预览窗口丢掉的开场照样进包', async () => {
  const { svc } = makeService({
    // 长会话：预览只剩最后两条，首条早就不在里面。
    previewMessages: [
      { role: 'assistant', text: '已经改完路由' },
      { role: 'user', text: '再补个测试' },
    ],
    readOpeningUserMessage: async () => '最初的诉求：把登录页改成手机号验证码登录',
  })
  const body = await readPackage(await svc.create(createArgs))
  assert.ok(body.includes('## Original request (first user message)'))
  assert.ok(body.includes('最初的诉求：把登录页改成手机号验证码登录'))
  // 取到了真首条 → 不该出现「可能不是首条」的降级说明。
  assert.ok(!body.includes('may not be the very first message'))
})

test('handoff: 读不到首条时降级到预览并写明，而不是静默省略', async () => {
  const { svc } = makeService({ readOpeningUserMessage: async () => null })
  const body = await readPackage(await svc.create(createArgs))
  assert.ok(body.includes('## Original request (first user message)'))
  assert.ok(body.includes('第一条消息内容'))
  assert.ok(body.includes('may not be the very first message'))
})

test('handoff: 首条与预览重复时，摘要段不再重复它', async () => {
  const { svc } = makeService({ readOpeningUserMessage: async () => '第一条消息内容' })
  const body = await readPackage(await svc.create(createArgs))
  const digest = body.slice(body.indexOf('## Recent conversation digest'))
  assert.ok(!digest.includes('第一条消息内容'))
  // 重复的首条不该把摘要一起吃掉。
  assert.ok(digest.includes('回复内容'))
  // Original request 仍保留原始诉求本身。
  assert.ok(body.includes('第一条消息内容'))
})

test('handoff: 摘要超预算从最早的预览丢起，原始诉求与收尾状态保住', async () => {
  const previewMessages = Array.from({ length: 40 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', text: `第${index}条`.padEnd(500, 'x') }))
  const { svc } = makeService({
    previewMessages,
    readOpeningUserMessage: async () => '最初的诉求',
  })
  const body = await readPackage(await svc.create(createArgs))
  assert.ok(body.includes('最初的诉求'))
  assert.ok(body.includes('第39条'))
  assert.ok(!body.includes('第0条'))
  assert.match(body, /\d+ earlier preview messages omitted/)
})

test('handoff: 原始诉求过长保头尾，不整段砍掉', async () => {
  const long = `${'开头：需求背景说明。'.repeat(800)}结尾：验收标准是跑通全部用例。`
  const { svc } = makeService({ readOpeningUserMessage: async () => long })
  const body = await readPackage(await svc.create(createArgs))
  assert.ok(body.includes('开头：需求背景说明。'))
  assert.ok(body.includes('结尾：验收标准是跑通全部用例。'))
  assert.ok(body.includes('原始诉求过长，中间省略'))
})

test('handoff: readPackage 按记录 id 读回正文，路径不接受调用方给', async () => {
  const fs = await import('node:fs')
  const { svc } = makeService()
  const created = await svc.create(createArgs)
  assert.ok(created.ok)
  if (!created.ok) return

  const read = await svc.readPackage(created.record.id)
  assert.ok(read.ok)
  if (!read.ok) return
  assert.equal(read.path, created.record.packagePath)
  assert.ok(read.content.includes('Handoff context'))

  // 畸形 id（含分隔符）直接挡掉，不去碰文件系统。
  assert.deepEqual(await svc.readPackage('../../etc/passwd'), { ok: false, reason: 'INVALID_ID' })
  // 合法形状但库里没有的记录。
  assert.deepEqual(await svc.readPackage('hnd-0123456789abcdef'), { ok: false, reason: 'RECORD_NOT_FOUND' })

  // 包文件被清理（userData 不在版本库里）→ FILE_NOT_FOUND，而不是抛错。
  fs.rmSync(created.record.packagePath, { force: true })
  assert.deepEqual(await svc.readPackage(created.record.id), { ok: false, reason: 'FILE_NOT_FOUND' })
})

test('handoff: 包里带来源标识（会话 id / 项目 / 分支），缺字段就不写空行', async () => {
  const fs = await import('node:fs')
  const withIds = makeService({ viewExtra: { sessionId: 'sess-abc', cwd: '/home/wsl/app', branch: 'feat/handoff' } })
  const created = await withIds.svc.create(createArgs)
  assert.ok(created.ok)
  if (!created.ok) return
  const body = fs.readFileSync(created.record.packagePath, 'utf8')
  assert.ok(body.includes('- Source session id: sess-abc'))
  assert.ok(body.includes('- Source project: /home/wsl/app'))
  assert.ok(body.includes('- Source branch: feat/handoff'))

  // 默认 fixture 没有这三个字段 → 整行省略，不留 `- Source session id: ` 这种空值。
  const bare = makeService()
  const bareResult = await bare.svc.create(createArgs)
  assert.ok(bareResult.ok)
  if (!bareResult.ok) return
  const bareBody = fs.readFileSync(bareResult.record.packagePath, 'utf8')
  assert.ok(!bareBody.includes('Source session id'))
  assert.ok(!bareBody.includes('Source project'))
  assert.ok(!bareBody.includes('Source branch'))
})

test('handoff: manual 标志只打包落账，绝不拉起（会话页复制转交内容入口）', async () => {
  const launches = []
  const { svc } = makeService({
    startTargetRuntime: async (input) => {
      launches.push(input)
      return true
    },
    canAutoLaunch: () => true,
  })
  const result = await svc.create({ ...createArgs, targetAgent: 'claude', manual: true })
  assert.ok(result.ok)
  if (!result.ok) return
  assert.equal(launches.length, 0, 'manual 不碰运行时')
  assert.equal(result.record.mechanism, 'manual')
  assert.equal(result.record.status, 'pending')
  assert.ok(result.record.loadPrompt?.startsWith(`[#${result.record.id}] `))
  // 落库读回同样带 loadPrompt（记录浮层的复制入口靠它）。
  assert.equal(svc.list().find((item) => item.id === result.record.id)?.loadPrompt, result.record.loadPrompt)
})

test('handoff: full 包依次包含 brief / where it stopped / original request / index，meta 无 Operator note', async () => {
  const { svc } = makeService({
    readOpeningUserMessage: async () => '最初的诉求：把路由改完',
    readFullTranscript: async () => ({
      messages: [
        { role: 'user', text: '最初的诉求：把路由改完', timestamp: '2026-10-27T10:00:00.000Z' },
        { role: 'assistant', text: '路由已改好', timestamp: '2026-10-27T10:01:00.000Z' },
      ],
      truncated: false,
      omittedEvents: 0,
    }),
  })
  const created = await svc.create({ ...createArgs, manual: true, transcript: 'full', note: '目标：接续路由改造；已完成：主路由；未完成：测试' })
  assert.ok(created.ok)
  if (!created.ok) return
  const body = readFileSync(created.record.packagePath, 'utf8')
  for (const heading of ['## Handoff brief', '## Where it stopped', '## Original request', '## Index', '## Full transcript']) assert.ok(body.includes(heading), heading)
  assert.ok(!body.includes('Operator note'))
  assert.ok(body.indexOf('## Handoff brief') < body.indexOf('## Where it stopped'))
  assert.ok(body.indexOf('## Where it stopped') < body.indexOf('## Original request'))
  assert.ok(body.indexOf('## Index') < body.indexOf('## Full transcript'))
})

test('handoff: 交接摘要 note 优先，其次源会话约定块；都没有则省略整节', async () => {
  const block = '## Handoff brief\n会话里写的结论：别覆盖已改好的路由'
  const transcriptFixture = async () => ({ messages: [{ role: 'assistant', text: block, timestamp: null }], truncated: false, omittedEvents: 0 })

  // note 优先：包顶用 note。
  const withNote = makeService({ readFullTranscript: transcriptFixture })
  const r1 = await withNote.svc.create({ ...createArgs, manual: true, transcript: 'full', note: '人工填写的交接摘要' })
  assert.ok(r1.ok)
  if (!r1.ok) return
  const b1 = readFileSync(r1.record.packagePath, 'utf8')
  assert.ok(b1.includes('人工填写的交接摘要'))
  assert.ok(b1.indexOf('人工填写的交接摘要') < b1.indexOf('## Where it stopped'))

  // 无 note → 提取会话块，且正文不重复出现。
  const extractOnly = makeService({ readFullTranscript: transcriptFixture })
  const r2 = await extractOnly.svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(r2.ok)
  if (!r2.ok) return
  const b2 = readFileSync(r2.record.packagePath, 'utf8')
  assert.equal(b2.split('会话里写的结论：别覆盖已改好的路由').length - 1, 1)
  assert.ok(b2.indexOf('## Handoff brief') < b2.indexOf('## Where it stopped'))

  // 两者都无 → 整节省略。
  const none = makeService({ readFullTranscript: async () => ({ messages: [{ role: 'user', text: '普通消息' }], truncated: false, omittedEvents: 0 }) })
  const r3 = await none.svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(r3.ok)
  if (!r3.ok) return
  assert.ok(!readFileSync(r3.record.packagePath, 'utf8').includes('## Handoff brief'))
})

test('handoff: 全量包不含注入正文，含省略计数行', async () => {
  const { svc } = makeService({
    readFullTranscript: async () => ({
      messages: [
        { role: 'system', text: '<local-command-caveat>Caveat: /remote-control</local-command-caveat>', timestamp: null },
        { role: 'system', text: '[SYSTEM NOTIFICATION - NOT USER INPUT]\n任务完成', timestamp: null },
        { role: 'user', text: '真实诉求', timestamp: null },
        { role: 'assistant', text: '好的', timestamp: null },
      ],
      truncated: false,
      omittedEvents: 0,
    }),
  })
  const created = await svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(created.ok)
  if (!created.ok) return
  const body = readFileSync(created.record.packagePath, 'utf8')
  assert.ok(!body.includes('local-command-caveat'))
  assert.ok(!body.includes('SYSTEM NOTIFICATION'))
  assert.ok(body.includes('_2 条系统通知/命令回显已省略_'))
  assert.ok(body.includes('真实诉求'))
})

test('handoff: where it stopped 取末 6 条实质消息并附最后失败线索', async () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', text: `消息${index}`, timestamp: null }))
  messages.push({ role: 'assistant', text: 'Error: 构建失败，缺少依赖', timestamp: null })
  const { svc } = makeService({ readFullTranscript: async () => ({ messages, truncated: false, omittedEvents: 0 }) })
  const created = await svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(created.ok)
  if (!created.ok) return
  const body = readFileSync(created.record.packagePath, 'utf8')
  const where = body.slice(body.indexOf('## Where it stopped'), body.indexOf('## Original request'))
  assert.ok(!where.includes('消息4'))
  assert.ok(where.includes('消息5'))
  assert.ok(where.includes('消息9'))
  assert.ok(where.includes('Last failure') && where.includes('构建失败'))
  assert.equal((where.match(/^- \[/gm) ?? []).length, 6)
})

test('handoff: index 最多 40 条用户消息，超出用省略行', async () => {
  const messages = Array.from({ length: 45 }, (_, index) => ({ role: 'user', text: `指令${index}`, timestamp: null }))
  const { svc } = makeService({ readFullTranscript: async () => ({ messages, truncated: false, omittedEvents: 0 }) })
  const created = await svc.create({ ...createArgs, manual: true, transcript: 'full' })
  assert.ok(created.ok)
  if (!created.ok) return
  const body = readFileSync(created.record.packagePath, 'utf8')
  const index = body.slice(body.indexOf('## Index'), body.indexOf('## Full transcript'))
  assert.ok(index.includes('40. 指令39'))
  assert.ok(!index.includes('41. 指令40'))
  assert.ok(index.includes('…'))
})

test('handoff: 目标只有桌面端（canAutoLaunch=false）→ 不试拉命令，直接按手动加载记账', async () => {
  const launches = []
  const { svc } = makeService({
    startTargetRuntime: async (input) => {
      launches.push(input)
      return true
    },
    canAutoLaunch: (agent) => agent !== 'workbuddy',
  })
  const result = await svc.create({ ...createArgs, targetAgent: 'workbuddy' })
  assert.ok(result.ok)
  if (!result.ok) return
  assert.equal(launches.length, 0, '不可拉起的目标不该 spawn 命令')
  assert.equal(result.record.mechanism, 'manual')
  assert.equal(result.record.status, 'pending')
  assert.ok(result.record.loadPrompt?.includes('[#'), '加载提示仍要进记录，供用户复制粘贴')

  // 对照：同一 fixture 下可拉起的目标仍会 spawn。
  const launched = await svc.create({ ...createArgs, targetAgent: 'codex', note: '对照组' })
  assert.ok(launched.ok)
  assert.equal(launches.length, 1)
})
