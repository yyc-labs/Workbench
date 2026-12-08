import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { REGEX_METACHARACTER_CHARS, hasRegexMetacharacters } = loadTsModule('src/core/electron/main/local-agent/tools/search-query.ts')
const { LOCAL_AGENT_TOOL_SPECS } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')

test('every documented regex metacharacter is detected', () => {
  for (const char of REGEX_METACHARACTER_CHARS) {
    assert.equal(hasRegexMetacharacters(`extname${char}suffix`), true, `${JSON.stringify(char)} should count as a metacharacter`)
  }
})

test('plain queries are not treated as regex syntax', () => {
  for (const query of ['extname', 'foo bar', 'src/core/shared', 'classifyFilePreviewPath', 'a.b', 'x_y-z']) {
    assert.equal(hasRegexMetacharacters(query), false, `${query} should stay plain`)
  }
})

test('the search_text description lists exactly the metacharacters the detector covers', () => {
  const spec = LOCAL_AGENT_TOOL_SPECS.find((item) => item.name === 'search_text')
  assert.ok(spec?.description, 'search_text should carry a description')
  const description = spec.description
  // 口径漂移就是在这里被抓住的：文案少列一个字符，模型就会少一个提示依据。
  for (const char of REGEX_METACHARACTER_CHARS) {
    assert.ok(description.includes(char), `search_text description is missing ${JSON.stringify(char)}`)
  }
  assert.ok(description.includes('includeGlobs is ignored'), 'search_text description should mention that a single-file search ignores includeGlobs')
})
