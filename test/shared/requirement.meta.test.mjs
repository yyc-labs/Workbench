import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const meta = loadTsModule('src/core/shared/requirement/requirementMeta.ts')

test('prompt 带上今天日期与原始描述', () => {
  const prompt = meta.buildRequirementMetaPrompt('今晚把登录页的报错修掉', new Date('2026-11-27T02:00:00Z'))
  assert.match(prompt, /2026-11-27/)
  assert.match(prompt, /今晚把登录页的报错修掉/)
  assert.match(prompt, /"scheduleMode"/)
})

test('解析裸 JSON、围栏 JSON 与夹带解释的输出', () => {
  const payload = '{"title":"修复登录报错","priority":"high","tags":["#缺陷","bug"],"scheduleMode":"tonight","reason":"用户说今晚"}'
  assert.deepEqual(meta.toRequirementMeta(meta.parseRequirementMetaOutput(payload)), {
    title: '修复登录报错',
    priority: 'high',
    tags: ['缺陷', 'bug'],
    scheduleMode: 'tonight',
    reason: '用户说今晚',
  })
  assert.ok(meta.parseRequirementMetaOutput(['```json', payload, '```'].join('\n')))
  assert.ok(meta.parseRequirementMetaOutput(['好的，结果如下：', payload, '希望有帮助。'].join('\n')))
  assert.equal(meta.parseRequirementMetaOutput('完全不是 JSON'), null)
})

test('CLI 噪声输出：多个花括号块里挑出元信息对象', () => {
  const noise = ['正在读取项目… {status: "start"}', '{"title":"整理归档","priority":"low","tags":["文档"],"scheduleMode":null,"reason":"不着急"}', '完成 ✓ {done: true}'].join('\n')
  const parsed = meta.parseRequirementMetaOutput(noise)
  assert.equal(parsed.title, '整理归档')
})

test('尾逗号与别名字段容错，非元信息对象不做要求', () => {
  assert.equal(meta.parseRequirementMetaOutput('{"title":"带尾逗号","tags":["a"],}').title, '带尾逗号')
  assert.equal(meta.toRequirementMeta({ summary: '换个字段名也行', priority: 'low' }).title, '换个字段名也行')
})

test('候选提取：多个可解析 JSON 全部列出并按标题去重', () => {
  const raw = ['{"title":"方案A","tags":[]}', '说明文字 {"title":"方案B","tags":[]}', '{"title":"方案A","tags":["重复"]}'].join('\n')
  const candidates = meta.extractRequirementMetaCandidates(raw)
  assert.deepEqual(
    candidates.map((item) => item.title),
    ['方案A', '方案B'],
  )
})

test('归一化非法字段：优先级、排期、标签与空标题', () => {
  assert.equal(meta.toRequirementMeta({ title: '', priority: 'urgent', tags: 'x', scheduleMode: 'next-month' }), null)
  const normalized = meta.toRequirementMeta({ title: '整理文档。', priority: 'URGENT', tags: ['文档', '文档', '', 1], scheduleMode: 'yesterday' })
  assert.equal(normalized.title, '整理文档')
  assert.equal(normalized.priority, 'normal')
  assert.deepEqual(normalized.tags, ['文档'])
  assert.equal(normalized.scheduleMode, null)
})

test('启发式兜底：从描述里猜标题、优先级、排期与标签', () => {
  const guess = meta.heuristicsRequirementMeta('明天重构一下上传接口，比较着急，因为阻塞了联调。\n补充说明')
  assert.equal(guess.title, '明天重构一下上传接口，比较着急，因为阻塞了联调')
  assert.equal(guess.priority, 'high')
  assert.equal(guess.scheduleMode, 'tomorrow')
  assert.ok(guess.tags.includes('接口'))
})

test('启发式跳过图片引用与标题行，空描述回落占位标题', () => {
  assert.equal(meta.heuristicsRequirementMeta('# 会议纪要\n![截图](./a.png)\n周末整理一下归档，不着急').title, '周末整理一下归档，不着急')
  assert.equal(meta.heuristicsRequirementMeta('周末整理一下归档，不着急').scheduleMode, 'weekend')
  assert.equal(meta.heuristicsRequirementMeta('周末整理一下归档，不着急').priority, 'low')
  assert.equal(meta.heuristicsRequirementMeta('![截图](./a.png)').title, '未命名需求')
  // 正文只剩图片时仍能靠图片路径之外的语句判断优先级和排期。
  const imageOnly = meta.heuristicsRequirementMeta('![周末计划](./a.png)\n周末整理一下归档，不着急')
  assert.equal(imageOnly.title, '周末整理一下归档，不着急')
  assert.equal(imageOnly.scheduleMode, 'weekend')
  assert.equal(imageOnly.priority, 'low')
})
