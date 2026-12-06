import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildMemoryIndex, buildMemoryRecordsSection, buildMemorySection, buildMemoryUsageRules, MEMORY_DIR_IGNORE_CONTENT, parseMemoryDocument, projectMemoryFilePath, userMemoryFilePath } = loadTsModule('src/core/shared/localAgent/memory.ts')

const DOC = `# 项目记忆

<!-- 一条一节。标题 = 能直接执行的一句话。 -->

## 这个仓库用 pnpm，不要 npm install
项目根有 pnpm-lock.yaml；npm 会改写 lock。

## 提交前跑 npm run typecheck
test 套件会起 electron 且慢。（来自 thread m1a2b3c）

## 方案 A 已否决
<!-- tags: architecture; kind: decision -->
因为它和 run-queue 的串行语义打架。
`

test('parse reads one entry per ## heading and keeps body text', () => {
  const entries = parseMemoryDocument(DOC)
  assert.equal(entries.length, 3)
  assert.equal(entries[0].title, '这个仓库用 pnpm，不要 npm install')
  assert.equal(entries[0].body, '项目根有 pnpm-lock.yaml；npm 会改写 lock。')
  assert.equal(entries[1].title, '提交前跑 npm run typecheck')
  assert.equal(entries[1].meta.tags, undefined)
})

test('parse pulls machine attributes out of a leading html comment', () => {
  const entries = parseMemoryDocument(DOC)
  assert.deepEqual(entries[2].meta, { tags: 'architecture', kind: 'decision' })
  // 注释被当作机器字段移出正文，不留进 body。
  assert.equal(entries[2].body, '因为它和 run-queue 的串行语义打架。')
})

test('parse ignores ## lines inside fenced code blocks', () => {
  const markdown = ['## 第一条', '示例：', '```md', '## 这不是记忆', '```', '## 第二条', '正文'].join('\n')
  const entries = parseMemoryDocument(markdown)
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ['第一条', '第二条'],
  )
  assert.match(entries[0].body, /## 这不是记忆/)
})

test('parse tolerates empty files, whitespace and CRLF', () => {
  assert.deepEqual(parseMemoryDocument(''), [])
  assert.deepEqual(parseMemoryDocument('   \n\n'), [])
  const crlf = parseMemoryDocument('## 用 pnpm\r\n理由\r\n')
  assert.equal(crlf.length, 1)
  assert.equal(crlf[0].title, '用 pnpm')
  assert.equal(crlf[0].body, '理由')
})

test('index keeps file order and caps entries at the budget', () => {
  const entries = Array.from({ length: 25 }, (_, index) => ({ title: `规则 ${index + 1}`, body: '', meta: {} }))
  const index = buildMemoryIndex(entries)
  assert.equal(index.lines.length, 20)
  assert.equal(index.lines[0], '规则 1')
  assert.equal(index.omitted, 5)
  // 顺序即优先级：不排序、不打分。
  assert.deepEqual(buildMemoryIndex(entries, { maxEntries: 3 }).lines, ['规则 1', '规则 2', '规则 3'])
})

test('index truncates long titles and normalizes whitespace', () => {
  const long = { title: `很长的标题${'啊'.repeat(200)}`, body: '', meta: {} }
  const line = buildMemoryIndex([long], { maxTitleChars: 10 }).lines[0]
  assert.equal(line.length, 10)
  assert.ok(line.endsWith('…'))
  assert.equal(buildMemoryIndex([{ title: '多  个\n空白', body: '', meta: {} }]).lines[0], '多 个 空白')
})

test('memory paths follow the agreed layout', () => {
  assert.equal(projectMemoryFilePath('D:/work/demo/'), 'D:/work/demo/.yworkbench/memory/MEMORY.md')
  assert.equal(userMemoryFilePath('C:/Users/demo'), 'C:/Users/demo/.yworkbench/agent-memory/MEMORY.md')
  assert.equal(MEMORY_DIR_IGNORE_CONTENT, '*\n!.gitignore\n')
})

test('section always ships the write rules, even with zero entries', () => {
  const section = buildMemorySection({ projectPath: 'D:/work/demo', homeDir: 'C:/Users/demo', projectEntries: [], userEntries: [] })
  assert.match(section, /D:\/work\/demo\/\.yworkbench\/memory\/MEMORY\.md/)
  assert.match(section, /C:\/Users\/demo\/\.yworkbench\/agent-memory\/MEMORY\.md/)
  assert.match(section, /Writing: prefer memory_save/)
  // 手写编辑的格式规则仍然要在：工具不可用时模型得知道怎么写。
  assert.match(section, /append a `## ` section/)
  // 索引在会话创建时冻结、会过期：必须写明「文件才是权威、动手前先读文件」。
  assert.match(section, /can be stale/)
  assert.match(section, /read the file before acting on a memory/)
  assert.match(section, /project memory index \(0 entries\):\n- \(none\)/)
  assert.match(section, /user memory index \(0 entries\):\n- \(none\)/)
})

test('usage part of the memory section stays byte-identical across projects', () => {
  const usage = buildMemoryUsageRules()
  // 路径、索引一律不许出现：system 排在最前，任何一处变化都会连坐工具定义。
  assert.doesNotMatch(usage, /D:\/work\/demo/)
  assert.doesNotMatch(usage, /\.yworkbench/)
  assert.doesNotMatch(usage, /memory index/)
  assert.equal(usage, buildMemoryUsageRules())

  // 位置与两份索引改在项目上下文段里。
  const records = buildMemoryRecordsSection({ projectPath: 'D:/work/demo', homeDir: 'C:/Users/demo', projectEntries: [], userEntries: [] })
  assert.match(records, /^- Project memory: D:\/work\/demo\/\.yworkbench\/memory\/MEMORY\.md/m)
  assert.match(records, /project memory index \(0 entries\):\n- \(none\)/)
  assert.match(records, /^- User memory \(all projects\): C:\/Users\/demo\/\.yworkbench\/agent-memory\/MEMORY\.md/m)
  assert.match(records, /user memory index \(0 entries\):\n- \(none\)/)
})

// 单一入口仍把两段拼在一起：旧调用方不受影响。
test('combined section keeps the usage rules before the records', () => {
  const section = buildMemorySection({ projectPath: 'D:/work/demo', homeDir: 'C:/Users/demo', projectEntries: [], userEntries: [] })
  assert.ok(section.indexOf('Writing: prefer memory_save') < section.indexOf('Project memory:'))
  assert.ok(section.indexOf('Project memory:') < section.indexOf('user memory index'))
})

test('section labels each entry with its scope and reports omissions', () => {
  const projectEntries = Array.from({ length: 22 }, (_, index) => ({ title: `p${index + 1}`, body: '', meta: {} }))
  const userEntries = [{ title: '用户偏好中文', body: '', meta: {} }]
  const section = buildMemorySection({ projectPath: 'D:/work/demo', homeDir: 'C:/Users/demo', projectEntries, userEntries })
  assert.match(section, /- \[project\] p1/)
  assert.match(section, /- \[user\] 用户偏好中文/)
  assert.match(section, /project memory index \(22 entries\)/)
  assert.match(section, /… 2 more entries in the file/)
  // 正文不进提示词。
  assert.doesNotMatch(section, /pnpm-lock\.yaml/)
})
