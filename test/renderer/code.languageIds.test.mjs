import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CODE_LANGUAGE_BY_EXTENSION, CODE_LANGUAGE_BY_FILENAME, inferCodeLanguage } = loadTsModule('src/core/shared/codeLanguage.ts')
const { collectTextmateLanguageIds } = loadTsModule('src/core/renderer/lib/textmate/textmate.languageIds.ts')

test('inferCodeLanguage 按扩展名映射常用语言 id', () => {
  assert.equal(inferCodeLanguage('src/App.tsx'), 'typescriptreact')
  assert.equal(inferCodeLanguage('src/App.jsx'), 'javascriptreact')
  assert.equal(inferCodeLanguage('src/main.ts'), 'typescript')
  assert.equal(inferCodeLanguage('src/main.mjs'), 'javascript')
  assert.equal(inferCodeLanguage('src/theme.scss'), 'scss')
  assert.equal(inferCodeLanguage('src/theme.less'), 'less')
  assert.equal(inferCodeLanguage('server/main.go'), 'go')
  assert.equal(inferCodeLanguage('scripts/build.sh'), 'shell')
  assert.equal(inferCodeLanguage('deploy/values.yaml'), 'yaml')
  assert.equal(inferCodeLanguage('CMakeLists.txt'), 'cmake')
  assert.equal(inferCodeLanguage('docs/examples/yscene/architecture.yscene'), 'json')
})

test('inferCodeLanguage 处理文件名特例、大小写与反斜杠路径', () => {
  assert.equal(inferCodeLanguage('Dockerfile'), 'dockerfile')
  assert.equal(inferCodeLanguage('docker/Dockerfile.dev'), 'dockerfile')
  assert.equal(inferCodeLanguage('Makefile'), 'make')
  assert.equal(inferCodeLanguage('.env'), 'ini')
  assert.equal(inferCodeLanguage('.env.local'), 'ini')
  assert.equal(inferCodeLanguage('.envrc'), 'shell')
  assert.equal(inferCodeLanguage('SRC\\COMPONENTS\\BUTTON.TSX'), 'typescriptreact')
  assert.equal(inferCodeLanguage('README.md'), 'markdown')
  assert.equal(inferCodeLanguage('LICENSE'), 'plaintext')
  assert.equal(inferCodeLanguage(''), 'plaintext')
})

test('语言推断表里的 id 都能在 TextMate 清单中命中', () => {
  const knownIds = collectTextmateLanguageIds()
  const unknown = [...new Set([...Object.values(CODE_LANGUAGE_BY_EXTENSION), ...Object.values(CODE_LANGUAGE_BY_FILENAME)])].filter((id) => id !== 'plaintext' && !knownIds.has(id))
  assert.deepEqual(unknown, [], `以下语言 id 未在 tm-grammars 清单中注册，会静默无高亮：${unknown.join(', ')}`)
})
