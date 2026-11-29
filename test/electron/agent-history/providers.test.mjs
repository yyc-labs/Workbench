import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { loadTsModule } from '../../helpers/load-ts-module.mjs'

const typesMod = loadTsModule('src/core/electron/main/agent-history/providers/types.ts')
const claudeMod = loadTsModule('src/core/electron/main/agent-history/providers/claude/provider.ts')
const codebuddyMod = loadTsModule('src/core/electron/main/agent-history/providers/codebuddy/provider.ts')
const workbuddyMod = loadTsModule('src/core/electron/main/agent-history/providers/workbuddy/provider.ts')
const codexMod = loadTsModule('src/core/electron/main/agent-history/providers/codex/provider.ts')
const normalizerMod = loadTsModule('src/core/electron/main/agent-history/path-normalizer.ts')
const localFsMod = loadTsModule('src/core/electron/main/agent-history/datasource/local-fs.ts')

/** Stage 1: all provider IO now goes through a data source routed per project context. */
const localFs = localFsMod.createLocalFsDataSource()

function makeTempRoot() {
  return mkdtempSync(join(tmpdir(), 'agent-history-test-'))
}

function contextOf(projectPath) {
  return { projectId: 'p1', nativePath: projectPath, executionEnvironment: 'windows' }
}

function candidateOf(filePath, mtimeMs = 1000, sizeBytes = 500) {
  return { agent: 'claude', filePath, mtimeMs, sizeBytes }
}

// ---------- bucket encoding / project isolation (路径与项目隔离) ----------

test('claude bucket encoding: non-alphanumeric to dash, case preserved', () => {
  assert.equal(normalizerMod.encodeClaudeBucketName('C:\\Users\\x'), 'C--Users-x')
  assert.equal(normalizerMod.encodeClaudeBucketName('D:\\work\\app'), 'D--work-app')
  assert.equal(normalizerMod.encodeClaudeBucketName('D:\\work\\application'), 'D--work-application')
})

test('codebuddy bucket encoding: lowercase, single dash, colon dropped', () => {
  assert.equal(normalizerMod.encodeCodebuddyBucketName('D:\\tools\\ide-electron'), 'd-tools-ide-electron')
  assert.equal(normalizerMod.encodeCodebuddyBucketName('D:\\work\\app'), 'd-work-app')
  assert.equal(normalizerMod.encodeCodebuddyBucketName('D:\\work\\application'), 'd-work-application')
})

test('bucket discovery only lists the project own bucket (similar names isolated)', async () => {
  const root = makeTempRoot()
  const projectsRoot = join(root, '.codebuddy', 'projects')
  const projectPath = join(root, 'work', 'app')
  const ownBucket = normalizerMod.encodeCodebuddyBucketName(projectPath)
  const otherBucket = normalizerMod.encodeCodebuddyBucketName(join(root, 'work', 'application'))
  assert.notEqual(ownBucket, otherBucket)
  mkdirSync(join(projectsRoot, ownBucket), { recursive: true })
  mkdirSync(join(projectsRoot, otherBucket), { recursive: true })
  writeFileSync(join(projectsRoot, ownBucket, 's1.jsonl'), '{}\n') // non-empty: stage 0 skips zero-byte files
  writeFileSync(join(projectsRoot, otherBucket, 's2.jsonl'), '{}\n')

  const provider = codebuddyMod.createCodebuddyAgentHistoryProvider({ getHomeDir: () => root })
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.equal(result.truncated, false)
  assert.ok(result.candidates[0].filePath.endsWith('s1.jsonl'))
})

test('discovery skips symlinked session files (file safety)', async () => {
  const root = makeTempRoot()
  const projectsRoot = join(root, '.claude', 'projects')
  const projectPath = join(root, 'work', 'app')
  const bucket = normalizerMod.encodeClaudeBucketName(projectPath)
  mkdirSync(join(projectsRoot, bucket), { recursive: true })
  const outside = join(root, 'outside.jsonl')
  writeFileSync(outside, '')
  writeFileSync(join(projectsRoot, bucket, 'own.jsonl'), '{}\n')
  try {
    symlinkSync(outside, join(projectsRoot, bucket, 'link.jsonl'), 'file')
  } catch {
    // Windows without symlink privilege: skip the link part of this test.
  }
  const provider = claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root })
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.ok(result.candidates[0].filePath.endsWith('own.jsonl'))
})

test('discovery of a missing bucket yields empty without error', async () => {
  const root = makeTempRoot()
  mkdirSync(join(root, '.claude', 'projects'), { recursive: true })
  const provider = claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root })
  const result = await provider.discover(contextOf(join(root, 'nope')), localFs)
  assert.deepEqual(result.candidates, [])
})

test('missing data source root raises SOURCE_UNAVAILABLE', async () => {
  const root = makeTempRoot()
  const provider = claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root })
  await assert.rejects(provider.discover(contextOf(join(root, 'x')), localFs), (error) => error.code === 'SOURCE_UNAVAILABLE')
})

// ---------- claude parsing (解析器) ----------

function writeClaudeFixture(filePath) {
  const lines = [
    JSON.stringify({ type: 'file-history-snapshot', messageId: 'x' }),
    JSON.stringify({ type: 'user', sessionId: 's-1', timestamp: '2026-10-20T10:00:00.000Z', cwd: 'D:\\proj\\app', gitBranch: 'main', isSidechain: false, message: { role: 'user', content: '帮我修 bug' } }),
    JSON.stringify({ type: 'user', sessionId: 's-1', timestamp: '2026-10-20T10:01:00.000Z', isSidechain: true, message: { role: 'user', content: 'sidechain noise' } }),
    JSON.stringify({ type: 'assistant', sessionId: 's-1', timestamp: '2026-10-20T10:02:00.000Z', cwd: 'D:\\proj\\app', gitBranch: 'main', message: { role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: '已修复' }] } }),
    JSON.stringify({ type: 'system', isMeta: true, content: 'noise' }),
    JSON.stringify({ type: 'user', timestamp: '2026-10-20T10:04:00.000Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'result-only' }] } }),
  ]
  // truncated tail line must be skipped, not crash
  writeFileSync(filePath, lines.join('\n') + '\n{"type":"user","timestamp":"2026-10-20T10:0')
}

test('claude parser: whitelist rows, sidechain excluded, truncated tail skipped', async () => {
  const root = makeTempRoot()
  const file = join(root, 'session.jsonl')
  writeClaudeFixture(file)
  const provider = claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession(candidateOf(file), localFs)

  assert.equal(session.agent, 'claude')
  assert.equal(session.sessionId, 's-1')
  assert.equal(session.title, '帮我修 bug')
  assert.equal(session.branch, 'main')
  assert.equal(session.cwd, 'D:\\proj\\app')
  assert.equal(session.model, 'claude-x')
  assert.equal(session.messageCount, 2)
  assert.deepEqual(
    session.previewMessages.map((message) => message.role),
    ['user', 'assistant'],
  )
  // The trailing tool-result row still counts as activity time.
  assert.equal(session.updatedAt, '2026-10-20T10:04:00.000Z')
  assert.equal(session.createdAt, '2026-10-20T10:00:00.000Z')
  assert.deepEqual(
    session.previewMessages.map((m) => m.text),
    ['帮我修 bug', '已修复'],
  )
  assert.ok(session.sessionKey.startsWith('ah-claude-'))
})

test('claude parser: compaction summary and injected rows render as system cards', async () => {
  const root = makeTempRoot()
  const file = join(root, 'compact.jsonl')
  writeFileSync(
    file,
    [
      JSON.stringify({ type: 'user', sessionId: 's-1', timestamp: '2026-10-20T10:00:00.000Z', message: { role: 'user', content: '真实诉求' } }),
      // CLI 把环境说明整段注入在 user 行上，不是人敲的话。
      JSON.stringify({ type: 'user', sessionId: 's-1', timestamp: '2026-10-20T10:00:30.000Z', message: { role: 'user', content: [{ type: 'text', text: '<system-reminder data-role="user-context">\n<env>win32</env>\n</system-reminder>' }] } }),
      JSON.stringify({ type: 'assistant', sessionId: 's-1', timestamp: '2026-10-20T10:01:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '回复' }] } }),
      // Context compaction writes an AI-authored summary onto a user row.
      JSON.stringify({ type: 'user', sessionId: 's-1', timestamp: '2026-10-20T10:02:00.000Z', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: [{ type: 'text', text: 'This session is being continued from a previous conversation…' }] } }),
      JSON.stringify({ type: 'assistant', sessionId: 's-1', timestamp: '2026-10-20T10:03:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: '继续回复' }] } }),
    ].join('\n'),
  )
  const provider = claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession(candidateOf(file), localFs)

  assert.equal(session.messageCount, 5)
  assert.deepEqual(
    session.previewMessages.map((message) => message.role),
    ['user', 'system', 'assistant', 'system', 'assistant'],
  )
  assert.equal(session.title, '真实诉求')
  assert.equal(session.updatedAt, '2026-10-20T10:03:00.000Z')

  // The paged transcript / full-text path follows the same classification.
  const extractMod = loadTsModule('src/core/electron/main/agent-history/fulltext/extract.ts')
  const page = await extractMod.readSessionMessagePage(localFs, 'claude', file, 100, 100)
  assert.equal(page.total, 5)
  assert.deepEqual(
    page.messages.map((message) => message.role),
    ['user', 'system', 'assistant', 'system', 'assistant'],
  )
  // 原始诉求仍然只认真人输入：摘要不能顶掉第一条用户消息。
  assert.equal(await extractMod.readFirstUserMessage(localFs, 'claude', file), '真实诉求')
})

test('codebuddy parser: system-injected rows render as system cards, real queries stay user', async () => {
  const root = makeTempRoot()
  const file = join(root, 'injected.jsonl')
  const userRow = (text, ts) => JSON.stringify({ timestamp: ts, type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
  writeFileSync(
    file,
    [
      userRow('<system-reminder data-role="user-context">\n<user_info>OS Version: win32</user_info>\n</system-reminder>', 1761000000000),
      userRow('<system-reminder data-role="additional-data">\n<current_time>Now</current_time>\n</system-reminder>\n<user_query>请继续完成未完成</user_query>', 1761000060000),
      JSON.stringify({ timestamp: 1761000120000, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }] }),
      userRow('<task-notification>\n<task-id>abc</task-id>\n<status>completed</status>\n</task-notification>', 1761000180000),
    ].join('\n'),
  )
  const provider = codebuddyMod.createCodebuddyAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession({ agent: 'codebuddy', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)

  assert.deepEqual(
    session.previewMessages.map((message) => message.role),
    ['system', 'user', 'assistant', 'system'],
  )
  // 标题/原始诉求取第一条真人输入，不是环境说明。
  assert.equal(session.title, '请继续完成未完成')
})

test('claude parser: empty file falls back to mtime updatedAt', async () => {
  const root = makeTempRoot()
  const file = join(root, 'empty.jsonl')
  writeFileSync(file, '')
  const provider = claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession(candidateOf(file, 1234), localFs)
  assert.equal(session.messageCount, 0)
  assert.equal(session.title, null)
  assert.equal(session.updatedAt, new Date(1234).toISOString())
})

// ---------- codebuddy parsing ----------

function writeCodebuddyFixture(filePath) {
  const lines = [
    JSON.stringify({ type: 'file-history-snapshot' }),
    JSON.stringify({ id: 'm1', timestamp: 1761000000000, type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }], sessionId: 'cb-1', cwd: 'D:\\proj\\app' }),
    JSON.stringify({ id: 'm2', timestamp: 1761000060000, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '世界' }] }),
    JSON.stringify({ type: 'summary', summary: '会话标题' }),
  ]
  writeFileSync(filePath, lines.join('\n'))
}

test('codebuddy parser: epoch-ms timestamps normalized, summary row as title', async () => {
  const root = makeTempRoot()
  const file = join(root, 'cb.jsonl')
  writeCodebuddyFixture(file)
  const provider = codebuddyMod.createCodebuddyAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession({ agent: 'codebuddy', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)

  assert.equal(session.agent, 'codebuddy')
  assert.equal(session.sessionId, 'cb-1')
  assert.equal(session.title, '会话标题')
  assert.equal(session.messageCount, 2)
  assert.deepEqual(
    session.previewMessages.map((message) => message.role),
    ['user', 'assistant'],
  )
  assert.equal(session.createdAt, new Date(1761000000000).toISOString())
  assert.equal(session.updatedAt, new Date(1761000060000).toISOString())
  assert.deepEqual(
    session.previewMessages.map((m) => m.text),
    ['你好', '世界'],
  )
  assert.ok(session.sessionKey.startsWith('ah-codebuddy-'))
})

test('codebuddy parser renders configured image blobs before the message text', async () => {
  const root = makeTempRoot()
  const file = join(root, 'cb-image.jsonl')
  const row = {
    id: 'image-message',
    timestamp: 1761000000000,
    type: 'message',
    role: 'user',
    content: [
      { type: 'input_text', text: '设置一个最大高度' },
      { type: 'image_blob_ref', blob_id: 'blob-1', blob_path: 'C:\\Users\\x\\.codebuddy\\blobs\\47\\image.png' },
    ],
  }
  writeFileSync(file, JSON.stringify(row))
  const provider = codebuddyMod.createCodebuddyAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession({ agent: 'codebuddy', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)
  assert.match(session.previewMessages[0].text, /^<image path=/)
  assert.match(session.previewMessages[0].text, /设置一个最大高度$/)
})

test('codebuddy parser: missing summary falls back to first user prompt', async () => {
  const root = makeTempRoot()
  const file = join(root, 'cb2.jsonl')
  writeFileSync(file, JSON.stringify({ id: 'm1', timestamp: 1761000000000, type: 'message', role: 'user', content: [{ type: 'input_text', text: '  首条 prompt 内容  ' }] }))
  const provider = codebuddyMod.createCodebuddyAgentHistoryProvider({ getHomeDir: () => root })
  const session = await provider.parseSession({ agent: 'codebuddy', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)
  assert.equal(session.title, '首条 prompt 内容')
})

// ---------- workbuddy parsing（仅桌面端智能体：可读、可转交，不可拉起）----------

function makeWorkbuddyProvider(root) {
  return workbuddyMod.createWorkbuddyAgentHistoryProvider({ getHomeDir: () => root })
}

test('workbuddy provider: 无终端版 → nativeResume 关、launch 显式 null（不回落内置模板表）', () => {
  const provider = makeWorkbuddyProvider(makeTempRoot())
  assert.equal(provider.id, 'workbuddy')
  assert.equal(provider.capabilities.nativeResume, false)
  assert.equal(provider.capabilities.preview, true)
  assert.equal(provider.capabilities.fullTranscript, true)
  assert.equal(provider.capabilities.incrementalRead, true)
  assert.equal(provider.launch, null)
})

test('workbuddy bucket discovery reads ~/.workbuddy/projects（与 codebuddy 目录互不串）', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'work', 'app')
  const bucket = normalizerMod.encodeCodebuddyBucketName(projectPath)
  mkdirSync(join(root, '.workbuddy', 'projects', bucket), { recursive: true })
  mkdirSync(join(root, '.codebuddy', 'projects', bucket), { recursive: true })
  writeFileSync(join(root, '.workbuddy', 'projects', bucket, 'wb.jsonl'), '{}\n')
  writeFileSync(join(root, '.codebuddy', 'projects', bucket, 'cb.jsonl'), '{}\n')

  const result = await makeWorkbuddyProvider(root).discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.ok(result.candidates[0].filePath.endsWith('wb.jsonl'))
  assert.equal(result.candidates[0].agent, 'workbuddy')
})

test('workbuddy 缺数据源时报 SOURCE_UNAVAILABLE（不静默出空列表）', async () => {
  const err = await makeWorkbuddyProvider(makeTempRoot())
    .discover(contextOf('D:\\work\\app'), localFs)
    .then(
      () => null,
      (error) => error,
    )
  assert.equal(err?.code, 'SOURCE_UNAVAILABLE')
})

test('workbuddy parser: ai-title 行做标题，只吃 type=message 的行', async () => {
  const root = makeTempRoot()
  const file = join(root, 'wb.jsonl')
  const lines = [
    JSON.stringify({ type: 'file-history-snapshot', cwd: 'c:\\work\\app' }),
    JSON.stringify({ id: 'm1', timestamp: 1761000000000, type: 'message', role: 'user', content: [{ type: 'input_text', text: '做个动画' }], sessionId: 'wb-1', cwd: 'c:\\work\\app' }),
    JSON.stringify({ id: 'm2', timestamp: 1761000060000, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }], sessionId: 'wb-1' }),
    JSON.stringify({ id: 'r1', timestamp: 1761000070000, type: 'reasoning', providerData: { reasoning: '内部思考不该进正文' } }),
    JSON.stringify({ id: 'f1', timestamp: 1761000080000, type: 'function_call', name: 'Bash' }),
    JSON.stringify({ id: 't1', timestamp: 1761000090000, type: 'ai-title', aiTitle: '设计 js 全屏沉浸式播放动画', sessionId: 'wb-1', cwd: 'c:\\work\\app' }),
  ]
  writeFileSync(file, lines.join('\n'))
  const session = await makeWorkbuddyProvider(root).parseSession({ agent: 'workbuddy', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)

  assert.equal(session.agent, 'workbuddy')
  assert.equal(session.sessionId, 'wb-1')
  assert.equal(session.cwd, 'c:\\work\\app')
  assert.equal(session.title, '设计 js 全屏沉浸式播放动画')
  assert.equal(session.messageCount, 2)
  assert.deepEqual(
    session.previewMessages.map((m) => m.text),
    ['做个动画', '好的'],
  )
  assert.ok(session.sessionKey.startsWith('ah-workbuddy-'))
})

test('workbuddy parser: 没有 ai-title 行时回落首条用户消息，图片附件仍前置', async () => {
  const root = makeTempRoot()
  const file = join(root, 'wb-image.jsonl')
  const row = {
    id: 'm1',
    timestamp: 1761000000000,
    type: 'message',
    role: 'user',
    content: [
      { type: 'image_blob_ref', blob_id: 'blob-1', blob_path: 'C:\\Users\\x\\.workbuddy\\blobs\\47\\image.png' },
      { type: 'input_text', text: '看下这张截图' },
    ],
  }
  writeFileSync(file, JSON.stringify(row))
  const session = await makeWorkbuddyProvider(root).parseSession({ agent: 'workbuddy', filePath: file, mtimeMs: 1000, sizeBytes: 300 }, localFs)
  assert.equal(session.title, '看下这张截图')
  assert.match(session.previewMessages[0].text, /^<image path=/)
  assert.match(session.previewMessages[0].text, /看下这张截图$/)
})

// ---------- codex parsing + head filtering ----------

function writeCodexFixture(filePath, cwd) {
  const lines = [
    JSON.stringify({ timestamp: '2026-10-21T01:00:00.000Z', type: 'session_meta', payload: { id: 'cx-1', timestamp: '2026-10-21T01:00:00.000Z', cwd, originator: 'codex', cli_version: '1.0', git: { branch: 'dev' } } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:01.000Z', type: 'turn_context', payload: { cwd, model: 'gpt-5' } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:01.500Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are Codex, a runtime instruction' }] } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<user_instructions>wrapped</user_instructions>' }] } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:03.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '列出文件' }] } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:04.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }] } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:05.000Z', type: 'event_msg', payload: { type: 'turn_started' } }),
    JSON.stringify({ timestamp: '2026-10-21T01:00:06.000Z', type: 'response_item', payload: { type: 'function_call', name: 'ls' } }),
  ]
  writeFileSync(filePath, lines.join('\n'))
}

test('codex parser: meta/turn_context/message mapping, synthetic user text as system cards', async () => {
  const root = makeTempRoot()
  const file = join(root, 'rollout.jsonl')
  writeCodexFixture(file, 'D:\\proj\\app')
  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })
  const session = await provider.parseSession({ agent: 'codex', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)

  assert.equal(session.agent, 'codex')
  assert.equal(session.sessionId, 'cx-1')
  assert.equal(session.cwd, 'D:\\proj\\app')
  assert.equal(session.branch, 'dev')
  assert.equal(session.model, 'gpt-5')
  assert.equal(session.title, '列出文件')
  assert.equal(session.messageCount, 4)
  assert.deepEqual(
    session.previewMessages.map((message) => message.role),
    ['system', 'system', 'user', 'assistant'],
  )
  assert.equal(session.updatedAt, '2026-10-21T01:00:04.000Z')
  assert.ok(session.sessionKey.startsWith('ah-codex-'))
})

test('codex parser prefers the Codex session index thread_name for the session title', async () => {
  const root = makeTempRoot()
  const file = join(root, 'rollout.jsonl')
  writeCodexFixture(file, 'D:\\proj\\app')
  writeFileSync(join(root, 'session_index.jsonl'), JSON.stringify({ id: 'cx-1', thread_name: '会话真实标题' }))
  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })
  const session = await provider.parseSession({ agent: 'codex', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)
  assert.equal(session.title, '会话真实标题')
})

test('codex parser falls back to the state database title when the session index has no entry', async () => {
  const root = makeTempRoot()
  const file = join(root, 'rollout.jsonl')
  writeCodexFixture(file, 'D:\\proj\\app')
  const db = new DatabaseSync(join(root, 'state_5.sqlite'))
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL)')
  db.prepare('INSERT INTO threads (id, title) VALUES (?, ?)').run('cx-1', '数据库中的会话标题')
  db.close()
  writeFileSync(join(root, 'session_index.jsonl'), '')
  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })
  const session = await provider.parseSession({ agent: 'codex', filePath: file, mtimeMs: 1000, sizeBytes: 500 }, localFs)
  assert.equal(session.title, '数据库中的会话标题')
})

test('codex message paging returns the newest page then earlier messages without retaining the transcript', async () => {
  const root = makeTempRoot()
  const file = join(root, 'rollout.jsonl')
  writeCodexFixture(file, 'D:\\proj\\app')
  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })
  const candidate = { agent: 'codex', filePath: file, mtimeMs: 1000, sizeBytes: 500 }
  const newest = await provider.readMessages(candidate, localFs, 4, 1)
  assert.equal(newest.total, 4)
  assert.deepEqual(
    newest.messages.map((message) => message.text),
    ['好的'],
  )
  const older = await provider.readMessages(candidate, localFs, 1, 1)
  assert.deepEqual(
    older.messages.map((message) => message.text),
    ['You are Codex, a runtime instruction'],
  )
  assert.equal(older.messages[0].role, 'system')
})

test('codex discovery: head-read filters by exact project cwd, nested date dirs', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'proj', 'app')
  mkdirSync(join(root, 'sessions', '2026', '10', '20'), { recursive: true })
  mkdirSync(join(root, 'sessions', '2026', '10', '21'), { recursive: true })
  writeCodexFixture(join(root, 'sessions', '2026', '10', '20', 'rollout-a.jsonl'), projectPath)
  writeCodexFixture(join(root, 'sessions', '2026', '10', '21', 'rollout-b.jsonl'), join(root, 'other', 'project'))

  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.ok(result.candidates[0].filePath.endsWith('rollout-a.jsonl'))
})

test('codex discovery: changed head invalidates cached decision (same size rewrite)', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'proj', 'app')
  const sessionsDir = join(root, 'sessions', '2026', '10', '20')
  mkdirSync(sessionsDir, { recursive: true })
  const file = join(sessionsDir, 'rollout-a.jsonl')
  writeCodexFixture(file, projectPath)
  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })

  const first = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(first.candidates.length, 1)

  // Rewrite with a different cwd (same file length) and bump mtime.
  const otherCwd = projectPath.slice(0, -1)
  writeCodexFixture(file, otherCwd)
  const stat = await import('node:fs').then((fs) => fs.statSync(file))
  utimesSync(file, stat.atime, new Date(Date.now() + 5000))

  const second = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(second.candidates.length, 0)
})

test('codex session_meta missing → file never matches any project', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'proj', 'app')
  const sessionsDir = join(root, 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
  writeFileSync(join(sessionsDir, 'rollout-no-meta.jsonl'), JSON.stringify({ timestamp: '2026-10-21T01:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [] } }))
  const provider = codexMod.createCodexAgentHistoryProvider({ getCodexHome: () => root })
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 0)
})

// ---------- sessionKey (同 sessionId 不同数据源不冲突) ----------

test('same native sessionId across agents yields distinct stable keys', () => {
  const identityMod = loadTsModule('src/core/electron/main/agent-history/session-identity.ts')
  const a = identityMod.createSessionKey({ agent: 'claude', namespaceId: 'win32', filePath: 'd:\\x\\a.jsonl', nativeSessionId: 'same' })
  const b = identityMod.createSessionKey({ agent: 'codex', namespaceId: 'win32', filePath: 'd:\\x\\a.jsonl', nativeSessionId: 'same' })
  const a2 = identityMod.createSessionKey({ agent: 'claude', namespaceId: 'win32', filePath: 'd:\\x\\a.jsonl', nativeSessionId: 'same' })
  assert.notEqual(a, b)
  assert.equal(a, a2)
  const derived = identityMod.createSessionKey({ agent: 'claude', namespaceId: 'win32', filePath: 'd:\\x\\a.jsonl', nativeSessionId: null })
  assert.ok(derived.startsWith('ah-claude-'))
})

test('AgentHistoryFileError carries issue code', () => {
  const error = new typesMod.AgentHistoryFileError('FILE_TOO_LARGE', 'too big')
  assert.equal(error.code, 'FILE_TOO_LARGE')
  assert.ok(error instanceof Error)
})

assert.ok(existsSync(tmpdir()))

// ---------- qoder (claude 形状复用) + grok provider ----------

const qoderMod = loadTsModule('src/core/electron/main/agent-history/providers/qoder/provider.ts')
const grokMod = loadTsModule('src/core/electron/main/agent-history/providers/grok/provider.ts')
const registryMod = loadTsModule('src/core/electron/main/agent-history/provider-registry.ts')
const agentLaunchMod = loadTsModule('src/core/shared/agentHistory/agentLaunch.ts')

test('registry ships one provider per agent; 仅桌面端的 provider 声明没有命令行入口', () => {
  const registry = registryMod.createAgentHistoryProviderRegistry({ getHomeDir: () => 'C:\home', getCodexHome: () => 'C:\home\.codex' })
  assert.deepEqual(
    registry.all().map((provider) => provider.id),
    ['claude', 'codebuddy', 'codex', 'qodercli', 'qodercli-cn', 'grok', 'workbuddy'],
  )
  // 仅桌面端：provider 显式声明 null，不会被回落成「agent 名即命令」，也不进派发目录。
  assert.equal(registry.find('workbuddy').launch, null)
  assert.equal(agentLaunchMod.BUILTIN_AGENT_LAUNCH_IDS.includes('workbuddy'), false)
  for (const id of ['claude', 'codebuddy', 'grok']) {
    assert.ok(registry.find(id).launch?.args?.length, `${id} 有终端版却没带 prompt 参数模板`)
  }
})

test('provider 能力表：界面判据与主进程放行一致，仅桌面端整体不可拉起', () => {
  const adminMod = loadTsModule('src/core/electron/main/agent-history/provider-admin.ts')
  const registry = registryMod.createAgentHistoryProviderRegistry({ getHomeDir: () => 'C:\home', getCodexHome: () => 'C:\home\.codex' })
  const admin = adminMod.createAgentHistoryProviderAdmin({
    storageDir: () => makeTempRoot(),
    registry,
    loaderDeps: { getHomeDir: () => 'C:\home', getWslHomeDir: async () => null },
  })
  const byId = Object.fromEntries(admin.list().map((info) => [info.id, info]))
  const caps = (id) => ({ resumeSupported: byId[id].resumeSupported, launchSupported: byId[id].launchSupported, autoApproveSupported: byId[id].autoApproveSupported })
  // 每个内置 agent 都要有能力行，否则界面拿 undefined 当「支持」。
  assert.deepEqual(
    Object.keys(byId).filter((id) => byId[id].builtin),
    ['claude', 'codebuddy', 'codex', 'qodercli', 'qodercli-cn', 'grok', 'workbuddy'],
  )
  for (const id of ['claude', 'codebuddy', 'codex', 'grok', 'qodercli']) {
    assert.equal(byId[id].resumeSupported, true, `${id} 的 resume 已验证却没点亮`)
    assert.equal(byId[id].launchSupported, true)
  }
  // 未实测的 CLI：能拉起派发，但续聊不点亮（resume-service 也会拒）。
  assert.equal(byId['qodercli-cn'].resumeSupported, false)
  assert.equal(byId['qodercli-cn'].launchSupported, true)
  // 仅桌面端：续聊、自动拉起、免确认全关。
  assert.deepEqual(caps('workbuddy'), { resumeSupported: false, launchSupported: false, autoApproveSupported: false })
})

test('qodercli reuses the claude row shape under ~/.qoder/projects and resumes', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'work', 'app')
  const bucket = normalizerMod.encodeClaudeBucketName(projectPath)
  mkdirSync(join(root, '.qoder', 'projects', bucket), { recursive: true })
  writeClaudeFixture(join(root, '.qoder', 'projects', bucket, 's-9.jsonl'))

  const provider = qoderMod.createQoderAgentHistoryProvider('qodercli', { getHomeDir: () => root })
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0].agent, 'qodercli')

  const session = await provider.parseSession(result.candidates[0], localFs)
  assert.equal(session.agent, 'qodercli')
  assert.equal(session.sessionId, 's-1')
  assert.equal(session.title, '帮我修 bug')
  // qodercli --help 有 -r/--resume；qodercli-cn 本机没装，未实测即保持关闭。
  assert.equal(provider.capabilities.nativeResume, true)
  assert.equal(qoderMod.createQoderAgentHistoryProvider('qodercli-cn', { getHomeDir: () => root }).capabilities.nativeResume, false)
  // claude 保持已验证的 resume
  assert.equal(claudeMod.createClaudeAgentHistoryProvider({ getHomeDir: () => root }).capabilities.nativeResume, true)
})

test('qodercli-cn reads ~/.qoder-cn/projects, never the qodercli bucket', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'work', 'app')
  const bucket = normalizerMod.encodeClaudeBucketName(projectPath)
  mkdirSync(join(root, '.qoder', 'projects', bucket), { recursive: true })
  writeFileSync(join(root, '.qoder', 'projects', bucket, 'wrong.jsonl'), '{}\n')

  const provider = qoderMod.createQoderAgentHistoryProvider('qodercli-cn', { getHomeDir: () => root })
  await assert.rejects(provider.discover(contextOf(projectPath), localFs), (error) => error.code === 'SOURCE_UNAVAILABLE')
  mkdirSync(join(root, '.qoder-cn', 'projects', bucket), { recursive: true })
  writeFileSync(join(root, '.qoder-cn', 'projects', bucket, 'cn.jsonl'), '{}\n')
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.ok(result.candidates[0].filePath.endsWith('cn.jsonl'))
})

function writeGrokCorpus(root, projectPath, sessionDirName) {
  const sessionDir = join(root, '.grok', 'sessions', encodeURIComponent(projectPath), sessionDirName)
  mkdirSync(sessionDir, { recursive: true })
  const lines = [
    JSON.stringify({ type: 'system', content: 'You are Grok released by xAI.' }),
    JSON.stringify({ type: 'user', content: [{ type: 'text', text: '<user_info>\nOS Version: windows' }] }),
    JSON.stringify({ type: 'user', content: [{ type: 'text', text: '<system-reminder>\nskills\n</system-reminder>' }] }),
    JSON.stringify({ type: 'user', content: [{ type: 'text', text: '<user_query>\n修复登录页白屏\n</user_query>' }] }),
    JSON.stringify({ type: 'reasoning', content: 'thinking noise' }),
    JSON.stringify({ type: 'assistant', content: '好的，我来处理' }),
  ]
  writeFileSync(join(sessionDir, 'chat_history.jsonl'), lines.join('\n') + '\n')
  writeFileSync(join(sessionDir, 'events.jsonl'), '{"type":"tick"}\n')
  return sessionDir
}

test('grok provider discovers chat_history files per bucket and parses id/title/cwd', async () => {
  const root = makeTempRoot()
  const projectPath = join(root, 'work', 'app')
  writeGrokCorpus(root, projectPath, '019f9-session-uuid')
  // 别的项目目录不串
  writeGrokCorpus(root, join(root, 'work', 'application'), '019f9-other-uuid')

  const provider = grokMod.createGrokAgentHistoryProvider({ getHomeDir: () => root })
  const result = await provider.discover(contextOf(projectPath), localFs)
  assert.equal(result.candidates.length, 1)
  assert.ok(result.candidates[0].filePath.endsWith('chat_history.jsonl'))

  const session = await provider.parseSession(result.candidates[0], localFs)
  assert.equal(session.agent, 'grok')
  assert.equal(session.sessionId, '019f9-session-uuid')
  assert.equal(session.cwd, projectPath)
  assert.equal(session.title, '修复登录页白屏')
  // system/reasoning 不进消息，user 3 条 + assistant 1 条
  assert.equal(session.messageCount, 4)
  assert.equal(session.previewMessages.filter((m) => m.role === 'assistant').length, 1)
})

test('grok fulltext page extraction matches the provider whitelist', () => {
  const extractMod = loadTsModule('src/core/electron/main/agent-history/fulltext/extract.ts')
  const user = extractMod.extractRowMessage('grok', { type: 'user', content: [{ type: 'text', text: 'hi' }] })
  assert.deepEqual(user, { role: 'user', text: 'hi' })
  const assistant = extractMod.extractRowMessage('grok', { type: 'assistant', content: 'ok' })
  assert.deepEqual(assistant, { role: 'assistant', text: 'ok' })
  assert.equal(extractMod.extractRowMessage('grok', { type: 'system', content: 'noise' }), null)
  // qoder 行走 claude 分支
  const qoderRow = extractMod.extractRowMessage('qodercli', { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
  assert.deepEqual(qoderRow, { role: 'assistant', text: 'done' })
})
