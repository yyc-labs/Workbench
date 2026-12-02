import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildRgSearchArgs } = loadTsModule('src/core/electron/main/local-agent/file-ops.ts')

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