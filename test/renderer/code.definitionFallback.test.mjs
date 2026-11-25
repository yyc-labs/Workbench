import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { collectRelativeImportBindings, findImportedSymbolPosition, resolveRelativeImportDefinition } = loadTsModule('src/core/renderer/pages/code/code.definitionFallback.ts')

test('collectRelativeImportBindings maps named/default/namespace relative imports', () => {
  const bindings = collectRelativeImportBindings(`import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readFile, type Stats as FileStats } from './file-utils'
import DefaultExport from '../default'
import * as helpers from './helpers'
import { type Foo, bar as baz } from "./mixed"
import './side-effect.css'
import React from 'react'
`)

  assert.deepEqual(bindings.get('readFile'), { importPath: './file-utils', importedName: 'readFile', localName: 'readFile' })
  assert.deepEqual(bindings.get('FileStats'), { importPath: './file-utils', importedName: 'Stats', localName: 'FileStats' })
  assert.deepEqual(bindings.get('DefaultExport'), { importPath: '../default', importedName: 'default', localName: 'DefaultExport' })
  assert.deepEqual(bindings.get('helpers'), { importPath: './helpers', importedName: '*', localName: 'helpers' })
  assert.deepEqual(bindings.get('Foo'), { importPath: './mixed', importedName: 'Foo', localName: 'Foo' })
  assert.deepEqual(bindings.get('baz'), { importPath: './mixed', importedName: 'bar', localName: 'baz' })
  assert.equal(bindings.has('join'), false)
  assert.equal(bindings.has('DatabaseSync'), false)
  assert.equal(bindings.has('React'), false)
})

test('collectRelativeImportBindings supports multi-line clauses and does not cross statement boundaries', () => {
  const bindings = collectRelativeImportBindings(`import Default, { alpha } from './combined'
import {
  beta,
  gamma as delta,
} from './multi-line'
import React, { useMemo } from 'react'
import { afterBare } from './after-bare'
`)

  assert.deepEqual(bindings.get('Default'), { importPath: './combined', importedName: 'default', localName: 'Default' })
  assert.deepEqual(bindings.get('alpha'), { importPath: './combined', importedName: 'alpha', localName: 'alpha' })
  assert.deepEqual(bindings.get('beta'), { importPath: './multi-line', importedName: 'beta', localName: 'beta' })
  assert.deepEqual(bindings.get('delta'), { importPath: './multi-line', importedName: 'gamma', localName: 'delta' })
  assert.equal(bindings.has('React'), false)
  assert.equal(bindings.has('useMemo'), false)
  assert.deepEqual(bindings.get('afterBare'), { importPath: './after-bare', importedName: 'afterBare', localName: 'afterBare' })
})

test('collectRelativeImportBindings does not cross into later export statements', () => {
  const bindings = collectRelativeImportBindings(`import fs from 'fs'
export { helper } from './helpers'
import {
  type Foo,
  Bar,
} from './types'
`)

  assert.equal(bindings.has('helper'), false)
  assert.deepEqual(bindings.get('Foo'), { importPath: './types', importedName: 'Foo', localName: 'Foo' })
  assert.deepEqual(bindings.get('Bar'), { importPath: './types', importedName: 'Bar', localName: 'Bar' })
})

test('collectRelativeImportBindings ignores dynamic import and import.meta', () => {
  const bindings = collectRelativeImportBindings(`const lazy = () => import('./lazy')
console.log(import.meta.url)
`)
  assert.equal(bindings.size, 0)
})

test('findImportedSymbolPosition prefers export declarations', () => {
  const source = `const notThis = 1
// createThing appears in a comment first
export function createThing() {}
`
  assert.deepEqual(findImportedSymbolPosition(source, 'createThing'), { lineNumber: 3, column: 17 })
})

test('findImportedSymbolPosition matches const/class/interface declarations', () => {
  const source = `interface Options { a: string }
export const value = 1
export abstract class Service {}
`
  assert.deepEqual(findImportedSymbolPosition(source, 'Options'), { lineNumber: 1, column: 11 })
  assert.deepEqual(findImportedSymbolPosition(source, 'value'), { lineNumber: 2, column: 14 })
  assert.deepEqual(findImportedSymbolPosition(source, 'Service'), { lineNumber: 3, column: 23 })
})

test('findImportedSymbolPosition falls back to non-exported declarations and skips comments', () => {
  const source = `// internalSymbol is mentioned here
function internalSymbol() {}
const other = 1
`
  assert.deepEqual(findImportedSymbolPosition(source, 'internalSymbol'), { lineNumber: 2, column: 10 })
})

test('findImportedSymbolPosition handles default and namespace imports', () => {
  const source = `const before = 1
export default function run() {}
`
  assert.deepEqual(findImportedSymbolPosition(source, 'default'), { lineNumber: 2, column: 8 })
  assert.deepEqual(findImportedSymbolPosition(source, '*'), { lineNumber: 1, column: 1 })
})

test('findImportedSymbolPosition returns null when the symbol is absent', () => {
  assert.equal(findImportedSymbolPosition('export const other = 1\n', 'missing'), null)
})

function bindingFor(word, importPath, importedName = word) {
  return { importPath, importedName, localName: word }
}

test('resolveRelativeImportDefinition locates a cold target file without any loaded model', async () => {
  const files = new Map([
    ['src/feature/target.ts', 'export interface Options { value: string }\n'],
    ['src/feature/index.ts', 'export function runTask() {}\n'],
  ])
  const statFile = async (relativePath) => {
    if (!files.has(relativePath)) throw new Error(`ENOENT ${relativePath}`)
    return { size: files.get(relativePath).length }
  }
  const readTextFile = async (relativePath) => files.get(relativePath) ?? null

  const named = await resolveRelativeImportDefinition({ binding: bindingFor('Options', './target'), currentFilePath: 'src/feature/source.ts', statFile, readTextFile })
  assert.deepEqual(named, { relativePath: 'src/feature/target.ts', lineNumber: 1, column: 18 })

  // 扩展名候选逐个探测后命中目录 index 入口。
  const viaIndex = await resolveRelativeImportDefinition({ binding: bindingFor('runTask', './'), currentFilePath: 'src/feature/source.ts', statFile, readTextFile })
  assert.deepEqual(viaIndex, { relativePath: 'src/feature/index.ts', lineNumber: 1, column: 17 })
})

test('resolveRelativeImportDefinition returns null when no candidate exists', async () => {
  const target = await resolveRelativeImportDefinition({
    binding: bindingFor('Missing', './missing'),
    currentFilePath: 'src/source.ts',
    statFile: async (relativePath) => {
      throw new Error(`ENOENT ${relativePath}`)
    },
    readTextFile: async () => null,
  })
  assert.equal(target, null)
})

test('resolveRelativeImportDefinition falls back to line 1 when the target text is unreadable', async () => {
  const target = await resolveRelativeImportDefinition({
    binding: bindingFor('thing', './binary'),
    currentFilePath: 'src/source.ts',
    statFile: async () => ({ size: 1 }),
    readTextFile: async () => null,
  })
  assert.deepEqual(target, { relativePath: 'src/binary.ts', lineNumber: 1, column: 1 })
})

test('resolveRelativeImportDefinition resolves a real repo import to its declaration line', async () => {
  const sourcePath = 'src/core/electron/main/agent-history/providers/codex/provider.ts'
  const sourceText = readFileSync(resolveFromRepo(sourcePath), 'utf8')
  const entry = [...collectRelativeImportBindings(sourceText)].find(([, binding]) => binding.importPath.startsWith('.'))
  assert.ok(entry, 'provider.ts 应包含相对路径导入')
  const [word, binding] = entry

  const target = await resolveRelativeImportDefinition({
    binding,
    currentFilePath: sourcePath,
    statFile: async (relativePath) => {
      readFileSync(resolveFromRepo(relativePath))
    },
    readTextFile: async (relativePath) => readFileSync(resolveFromRepo(relativePath), 'utf8'),
  })
  assert.ok(target, `${word} 应能解析到目标文件`)
  const targetLines = readFileSync(resolveFromRepo(target.relativePath), 'utf8').split(/\r?\n/)
  const lineText = targetLines[target.lineNumber - 1] ?? ''
  if (binding.importedName !== 'default' && binding.importedName !== '*') {
    assert.ok(lineText.includes(binding.importedName), `第 ${target.lineNumber} 行应包含 ${binding.importedName}：${lineText}`)
  }
})
