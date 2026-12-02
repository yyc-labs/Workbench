import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const rules = loadTsModule('src/core/shared/requirement/requirement.rules.ts')
const frontmatter = loadTsModule('src/core/shared/requirement/requirement.frontmatter.ts')

function makeRequirement(overrides = {}) {
  return {
    id: 'req-1',
    projectId: 'p1',
    title: '给转录页加导出',
    contentMd: '正文内容',
    status: 'todo',
    priority: 'normal',
    tags: [],
    scheduledAt: null,
    source: 'manual',
    dispatch: null,
    createdAt: 1,
    updatedAt: 2,
    links: [],
    excerpt: '',
    ...overrides,
  }
}

test('status machine keeps verifying reachable only from dispatched', () => {
  assert.equal(rules.canMoveRequirementStatus('dispatched', 'verifying'), true)
  assert.equal(rules.canMoveRequirementStatus('todo', 'verifying'), false)
  assert.equal(rules.canMoveRequirementStatus('scheduled', 'verifying'), false)
  assert.equal(rules.canMoveRequirementStatus('verifying', 'dispatched'), true)
  assert.equal(rules.canMoveRequirementStatus('verifying', 'done'), true)
  assert.equal(rules.canMoveRequirementStatus('dropped', 'done'), false)
  assert.equal(rules.canMoveRequirementStatus('dropped', 'todo'), true)
  assert.equal(rules.canMoveRequirementStatus('done', 'done'), true)
})

test('schedule shortcuts resolve against the local clock', () => {
  const wednesday = new Date(2026, 10, 25, 15, 30)
  assert.equal(rules.resolveScheduleAt('clear'), null)
  assert.equal(new Date(rules.resolveScheduleAt('today', wednesday)).getHours(), 0)

  const tonight = new Date(rules.resolveScheduleAt('tonight', wednesday))
  assert.equal(tonight.getHours(), 20)
  assert.equal(tonight.getDate(), 25)

  const tomorrow = new Date(rules.resolveScheduleAt('tomorrow', wednesday))
  assert.equal(tomorrow.getDate(), 26)
  assert.equal(tomorrow.getHours(), 0)

  const weekend = new Date(rules.resolveScheduleAt('weekend', wednesday))
  assert.equal(weekend.getDay(), 6)
  assert.equal(weekend.getDate(), 28)
})

test('weekend shortcut keeps today when already inside the weekend', () => {
  const saturday = new Date(2026, 10, 28, 9, 0)
  assert.equal(new Date(rules.resolveScheduleAt('weekend', saturday)).getDate(), 28)
})

test('day buckets separate overdue from today, week and later', () => {
  const now = new Date(2026, 10, 25, 12, 0)
  assert.equal(rules.requirementDayBucket(null, now), 'unscheduled')
  assert.equal(rules.requirementDayBucket(new Date(2026, 10, 24, 20, 0).getTime(), now), 'overdue')
  assert.equal(rules.requirementDayBucket(new Date(2026, 10, 25, 20, 0).getTime(), now), 'today')
  assert.equal(rules.requirementDayBucket(new Date(2026, 10, 27, 9, 0).getTime(), now), 'week')
  assert.equal(rules.requirementDayBucket(new Date(2026, 11, 25, 9, 0).getTime(), now), 'later')
  assert.equal(rules.isRequirementOverdue({ status: 'scheduled', scheduledAt: new Date(2026, 10, 20).getTime() }, now), true)
  assert.equal(rules.isRequirementOverdue({ status: 'todo', scheduledAt: new Date(2026, 10, 20).getTime() }, now), false)
})

test('requirement file names stay path-safe', () => {
  assert.equal(rules.requirementSlugFromFileName('req-1abc.md'), 'req-1abc')
  assert.equal(rules.requirementSlugFromFileName('导出单条记录-1a2b3c.md'), '导出单条记录-1a2b3c')
  assert.equal(rules.requirementSlugFromFileName('README.md'), null)
  assert.equal(rules.requirementSlugFromFileName('.gitignore'), null)
  assert.equal(rules.requirementSlugFromFileName('notes.txt'), null)
  assert.equal(rules.requirementSlugFromFileName('a..b.md'), null)
  assert.equal(rules.requirementSlugFromFileName('/etc/passwd.md'), null)
  assert.equal(rules.requirementSlugFromFileName('带 空格.md'), null)
  assert.equal(rules.requirementSlugFromFileName('结尾点...md'), null)
  assert.equal(rules.requirementSlugFromFileName('nul.md'), null)
  assert.equal(rules.requirementSlugFromFileName('CON.md'), null)
  assert.equal(rules.isSafeRequirementId('..\\evil'), false)
  assert.equal(rules.isSafeRequirementId('req-2026'), true)
  assert.equal(rules.isSafeRequirementId('导出单条记录-1a2b3c'), true)
  assert.equal(rules.projectRequirementsDirPath('D:\\tools\\demo\\'), 'D:\\tools\\demo/.yworkbench/requirements')
})

test('readable ids come from the title plus a hash', () => {
  assert.equal(rules.buildRequirementId('转录页支持导出单条记录', '1A2B3C'), '转录页支持导出单条记录-1a2b3c')
  assert.equal(rules.buildRequirementId('修复 / 登录: 超时?*问题', 'abcdef'), '修复-登录-超时-问题-abcdef')
  assert.equal(rules.buildRequirementId('  ', 'zz1122'), 'req-zz1122')
  assert.equal(rules.buildRequirementId('nul', '00000a'), 'req-00000a')
  assert.equal(rules.buildRequirementId('NFKＣ全角', 'ffffff'), 'NFKC全角-ffffff')

  const longTitle = '很长的中文标题'.repeat(20)
  const id = rules.buildRequirementId(longTitle, '123456')
  assert.ok(id.length <= 47, `id too long: ${id.length}`)
  assert.equal(rules.requirementSlugFromFileName(`${id}.md`), id)
})

test('title slugs always produce an accepted id', () => {
  const titles = ['【需求】导出', '', '....', '###', 'a/b/c', 'CON', 'nul.txt', '  空白  ', 'emoji 😀 混排']
  for (const title of titles) {
    const id = rules.buildRequirementId(title, '9f8e7d')
    assert.equal(rules.isSafeRequirementId(id), true, `rejected id for title "${title}": ${id}`)
  }
})

test('requirement file paths stay inside the requirements directory', () => {
  assert.equal(rules.requirementFilePath('/repo/.yworkbench/requirements', 'req-1'), '/repo/.yworkbench/requirements/req-1.md')
  assert.throws(() => rules.requirementFilePath('/repo/.yworkbench/requirements', '..\\..\\evil'), /Unsafe requirement id/)
  assert.throws(() => rules.requirementFilePath('/repo/.yworkbench/requirements', 'a/b'), /Unsafe requirement id/)
})

test('prompt points at the requirement file and lists collected links', () => {
  const requirement = makeRequirement({
    contentMd: '先看 [src/a.ts](src/a.ts) 再改。\n\n![截图](shot.png)',
    links: [{ label: 'src/a.ts', href: 'src/a.ts' }],
  })
  const prompt = rules.buildRequirementPrompt(requirement, '/repo/.yworkbench/requirements')
  // 行首锚点（各家 CLI 把首条 user 消息截到 120 字当标题，标记必须在最前才不会被截掉）。
  assert.ok(prompt.startsWith('[#req-1] '))
  assert.match(prompt, /\/repo\/\.yworkbench\/requirements\/req-1\.md/)
  assert.match(prompt, /## 相关引用\n- \[src\/a\.ts\]\(src\/a\.ts\)/)
  assert.match(prompt, /## 要求/)
})

test('empty body still yields an actionable prompt', () => {
  const prompt = rules.buildRequirementPrompt(makeRequirement({ contentMd: '   ' }), '/x')
  assert.match(prompt, /正文为空/)
})

test('requirement files round-trip through frontmatter', () => {
  const requirement = makeRequirement({
    title: '导出「带冒号: 的标题」',
    tags: ['transcript', 'export'],
    priority: 'high',
    status: 'dispatched',
    scheduledAt: 1_700_000_000_000,
    dispatch: {
      agent: 'claude',
      targetProjectId: 'p2',
      mechanism: 'startup-file',
      launched: true,
      packagePath: '/repo/.yworkbench/requirements/req-1.md',
      threadId: 'thread-7',
      dispatchedAt: 1_700_000_000_500,
    },
    contentMd: '## 目标\n\n链接 [docs/x.md](docs/x.md)\n',
  })
  const raw = frontmatter.serializeRequirement(requirement)
  const parsed = frontmatter.parseRequirementFile(raw, { projectId: 'p1', fallbackId: 'ignored' })

  assert.ok(parsed)
  assert.equal(parsed.id, requirement.id)
  assert.equal(parsed.title, requirement.title)
  assert.equal(parsed.status, 'dispatched')
  assert.equal(parsed.priority, 'high')
  assert.deepEqual(parsed.tags, ['transcript', 'export'])
  assert.equal(parsed.scheduledAt, 1_700_000_000_000)
  assert.equal(parsed.dispatch.agent, 'claude')
  assert.equal(parsed.dispatch.targetProjectId, 'p2')
  assert.equal(parsed.dispatch.mechanism, 'startup-file')
  assert.equal(parsed.dispatch.launched, true)
  assert.equal(parsed.dispatch.threadId, 'thread-7')
  assert.equal(parsed.contentMd, '## 目标\n\n链接 [docs/x.md](docs/x.md)')
  assert.deepEqual(parsed.links, [{ label: 'docs/x.md', href: 'docs/x.md' }])
})

test('built-in agent dispatch keeps its mechanism and bound thread id', () => {
  const parsed = frontmatter.parseRequirementFile('---\nid: req-3\ntitle: 内置派发\nstatus: dispatched\ndispatchAgent: "local-agent"\ndispatchMechanism: local-agent\ndispatchLaunched: true\ndispatchThread: "thread-3"\n---\n正文', {
    projectId: 'p1',
    fallbackId: 'req-3',
  })
  assert.equal(parsed.dispatch.mechanism, 'local-agent')
  assert.equal(parsed.dispatch.threadId, 'thread-3')
  assert.equal(parsed.status, 'dispatched')
})

test('hand-edited files tolerate missing and unknown fields', () => {
  const parsed = frontmatter.parseRequirementFile('---\nid: req-9\ntitle: 手写\nstatus: bogus\npriority: urgent\n---\n正文', {
    projectId: 'p1',
    fallbackId: 'req-9',
  })
  assert.equal(parsed.status, 'todo')
  assert.equal(parsed.priority, 'normal')
  assert.equal(parsed.scheduledAt, null)
  assert.equal(parsed.dispatch, null)
  assert.equal(parsed.excerpt, '正文')
})

test('non-requirement files are skipped instead of half-parsed', () => {
  assert.equal(frontmatter.parseRequirementFile('# 只是笔记\n没有 frontmatter', { projectId: 'p1', fallbackId: 'note' }), null)
  assert.equal(frontmatter.parseRequirementFile('---\nid: ../evil\ntitle: x\n---\n', { projectId: 'p1', fallbackId: 'note' }), null)
})

test('links ignore images, anchors and duplicates', () => {
  const links = frontmatter.extractRequirementLinks('[a](src/a.ts)\n![img](pic.png)\n[again](src/a.ts)\n[top](#section)\n[b](src/b.ts#L10)')
  assert.deepEqual(links, [
    { label: 'a', href: 'src/a.ts' },
    { label: 'b', href: 'src/b.ts#L10' },
  ])
})

test('excerpt strips markdown noise and caps length', () => {
  assert.equal(frontmatter.buildExcerpt('# 标题\n\n- **要点** `code`'), '要点 code')
  assert.equal(frontmatter.buildExcerpt('x'.repeat(200), 160).length, 161)
})
