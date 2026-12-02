import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { formatSearchSummary } = loadTsModule('src/core/electron/main/local-agent/tools/file-tools.ts')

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