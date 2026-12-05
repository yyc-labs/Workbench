import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { formatSearchResultSummary, formatSearchSummary } = loadTsModule('src/core/electron/main/local-agent/tools/file-tools.ts')

function miss(overrides = {}) {
  return { totalMatches: 0, fileCount: 0, matches: [], limited: false, ...overrides }
}

// 待查词在运行时拼出来：这行字面量一旦写进仓库，项目根搜索就会多命中自己，验收脚本的“0 命中”前提会被它消掉。
const metaQuery = ['extname', 'suffix'].join('|')

test('limited search summary shows shown/total in both locales', () => {
  const result = { totalMatches: 14193, fileCount: 848, shown: 80, limited: true }
  assert.equal(formatSearchSummary('zh-CN', result), '显示前 80 条，共 14193 条')
  assert.equal(formatSearchSummary('en-US', result), 'Showing first 80 of 14193 matches')
})

test('complete search summary omits the truncation wording', () => {
  const result = { totalMatches: 12, fileCount: 4, shown: 12, limited: false }
  assert.equal(formatSearchSummary('zh-CN', result), '共 12 条，4 个文件')
  assert.equal(formatSearchSummary('en-US', result), '12 matches in 4 files')
})

test('files-only summary is localized instead of hardcoding english', () => {
  const result = miss({ totalMatches: 2, fileCount: 2, matches: ['src/a.ts', 'src/b.ts'] })
  assert.equal(formatSearchResultSummary('zh-CN', { query: 'agent', regex: false, filesOnly: true, result }), '2 个文件命中')
  assert.equal(formatSearchResultSummary('en-US', { query: 'agent', regex: false, filesOnly: true, result }), '2 file(s) match')
  const truncated = miss({ totalMatches: 2, fileCount: 2, matches: ['src/a.ts'], limited: true })
  assert.equal(formatSearchResultSummary('zh-CN', { query: 'agent', regex: false, filesOnly: true, result: truncated }), '2 个文件命中（已截断）')
})

test('a literal-metacharacter zero-hit search appends the regex hint', () => {
  const input = { query: metaQuery, regex: false, filesOnly: false, result: miss() }
  assert.equal(formatSearchResultSummary('zh-CN', input), '共 0 条，0 个文件 · 查询按字面文本匹配；含正则元字符时请传 regex=true')
  assert.match(formatSearchResultSummary('en-US', input), /pass regex=true/)
})

test('the regex hint stays away when it would mislead', () => {
  // 命中非 0：说明字面文本确实存在，不该再劝模型改 regex。
  const hit = { query: metaQuery, regex: false, filesOnly: false, result: miss({ totalMatches: 3, fileCount: 1, matches: ['src/a.ts:1:1: x'] }) }
  assert.doesNotMatch(formatSearchResultSummary('zh-CN', hit), /regex=true/)
  // 已经按正则查了：提示没有意义。
  const asRegex = { query: metaQuery, regex: true, filesOnly: false, result: miss() }
  assert.doesNotMatch(formatSearchResultSummary('zh-CN', asRegex), /regex=true/)
  // 查询里没有元字符：0 命中就是真的没有，别误导。
  const plain = { query: 'zzz_nope_zzz', regex: false, filesOnly: false, result: miss() }
  assert.doesNotMatch(formatSearchResultSummary('zh-CN', plain), /regex=true/)
})
