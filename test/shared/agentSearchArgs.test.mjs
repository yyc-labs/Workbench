import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildRgSearchArgs, joinSearchDisplayPath } = loadTsModule('src/core/electron/main/local-agent/file-ops.ts')

function globValues(args) {
  return args.flatMap((arg, index) => (args[index - 1] === '--glob' ? [arg] : []))
}

test('exclusion globs are passed with --glob instead of as bare path arguments', () => {
  const args = buildRgSearchArgs({ query: 'agent', exclusions: { directories: ['.git', 'node_modules', 'dist'], files: ['.DS_Store'] } })
  assert.deepEqual(globValues(args), ['!**/.git/**', '!**/node_modules/**', '!**/dist/**', '!**/.DS_Store'])
  for (const [index, arg] of args.entries()) {
    if (arg.startsWith('!')) assert.equal(args[index - 1], '--glob', `bare exclusion pattern: ${arg}`)
  }
})

test('duplicate exclusions are collapsed', () => {
  const args = buildRgSearchArgs({ query: 'agent', exclusions: { directories: ['.git', '.git'], files: [] } })
  assert.deepEqual(globValues(args), ['!**/.git/**'])
})

test('include globs and the query are placed correctly', () => {
  const args = buildRgSearchArgs({ query: '--weird', includeGlobs: ['src/**/*.ts'], caseSensitive: true, exclusions: { directories: ['.git'], files: [] } })
  assert.ok(args.includes('--case-sensitive'))
  assert.ok(globValues(args).includes('src/**/*.ts'))
  const separator = args.lastIndexOf('--')
  assert.equal(args[separator + 1], '--weird')
  assert.equal(args[separator + 2], '.')
  assert.ok(args.includes('--max-columns'))
})

test('a single-file search targets that file instead of the directory', () => {
  // path 指到具体文件时，rg 的目标参数要从默认的 '.' 换成该文件名。
  const args = buildRgSearchArgs({ query: 'extname', target: 'file-tools.ts', exclusions: { directories: ['.git'], files: [] } })
  const separator = args.lastIndexOf('--')
  assert.equal(args[separator + 1], 'extname')
  assert.equal(args[separator + 2], 'file-tools.ts')
  // 单文件目标下 rg 默认不输出文件名，必须显式要回文件名，否则命中行解析不出来。
  assert.ok(args.includes('--with-filename'))
})

test('joinSearchDisplayPath returns paths that can be fed back to read_file', () => {
  assert.equal(joinSearchDisplayPath(undefined, 'src/a.ts'), 'src/a.ts')
  assert.equal(joinSearchDisplayPath('', './src/a.ts'), 'src/a.ts')
  // path 限定子目录时，命中路径要补回项目相对前缀，而不是只得到相对搜索根的一截。
  assert.equal(joinSearchDisplayPath('src/core', 'app/Foo.tsx'), 'src/core/app/Foo.tsx')
  assert.equal(joinSearchDisplayPath('src/core/', '.\\app\\Foo.tsx'), 'src/core/app/Foo.tsx')
  // 项目外搜索用绝对前缀（正斜杠形式，Windows 路径不出现反斜杠）。
  assert.equal(joinSearchDisplayPath('C:/projects/demo', 'a.ts'), 'C:/projects/demo/a.ts')
})
