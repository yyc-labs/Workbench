import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { applyProjectExclusionChange, normalizeProjectCodeExclusions } = loadTsModule('src/core/shared/projectExclusions.ts')

test('normalizeProjectCodeExclusions 归一化相对路径并拒绝越界条目', () => {
  const result = normalizeProjectCodeExclusions({
    excludedDirectories: [' src\\generated ', 'src/generated', '/abs', '../evil', 'a/../b'],
    includedDirectories: ['build/', 'build'],
  })
  assert.deepEqual(result, { excludedDirectories: ['src/generated'], includedDirectories: ['build'] })
})

test('normalizeProjectCodeExclusions 空配置/非法输入归一为 undefined', () => {
  assert.equal(normalizeProjectCodeExclusions(undefined), undefined)
  assert.equal(normalizeProjectCodeExclusions({}), undefined)
  assert.equal(normalizeProjectCodeExclusions({ excludedDirectories: [], includedDirectories: [] }), undefined)
  assert.equal(normalizeProjectCodeExclusions({ excludedDirectories: ['/abs', '../x'] }), undefined)
  assert.equal(normalizeProjectCodeExclusions('src'), undefined)
  assert.equal(normalizeProjectCodeExclusions(['src']), undefined)
})

test('applyProjectExclusionChange exclude 加入项目排除', () => {
  assert.deepEqual(applyProjectExclusionChange(undefined, { action: 'exclude', relativePath: 'src/generated' }), {
    excludedDirectories: ['src/generated'],
    includedDirectories: [],
  })
})

test('applyProjectExclusionChange include 压过同名项目排除（互斥维护）', () => {
  const excluded = { excludedDirectories: ['dist'], includedDirectories: [] }
  assert.deepEqual(applyProjectExclusionChange(excluded, { action: 'include', relativePath: 'dist' }), {
    excludedDirectories: [],
    includedDirectories: ['dist'],
  })
})

test('applyProjectExclusionChange 按子树互斥：排除父级会清掉其下的不排除项，反之亦然', () => {
  const withDescendantInclude = { excludedDirectories: ['build'], includedDirectories: ['build/cache', 'build/src'] }
  assert.deepEqual(applyProjectExclusionChange(withDescendantInclude, { action: 'exclude', relativePath: 'build/cache' }), {
    excludedDirectories: ['build', 'build/cache'],
    includedDirectories: ['build/src'],
  })
  assert.deepEqual(applyProjectExclusionChange(withDescendantInclude, { action: 'include', relativePath: 'build' }), {
    excludedDirectories: [],
    includedDirectories: ['build'],
  })
})

test('applyProjectExclusionChange remove-exclude 只撤销该路径条目', () => {
  const config = { excludedDirectories: ['a', 'a/b'], includedDirectories: [] }
  assert.deepEqual(applyProjectExclusionChange(config, { action: 'remove-exclude', relativePath: 'a' }), {
    excludedDirectories: ['a/b'],
    includedDirectories: [],
  })
})

test('applyProjectExclusionChange remove-include 只撤销该路径的放行 override（回落全局判定）', () => {
  const config = { excludedDirectories: [], includedDirectories: ['dist', 'dist/cache'] }
  assert.deepEqual(applyProjectExclusionChange(config, { action: 'remove-include', relativePath: 'dist' }), {
    excludedDirectories: [],
    includedDirectories: ['dist/cache'],
  })
  // 撤销后两张清单皆空 → 归一为 undefined，回落到纯全局配置。
  assert.equal(applyProjectExclusionChange({ excludedDirectories: [], includedDirectories: ['dist'] }, { action: 'remove-include', relativePath: 'dist' }), undefined)
})

test('applyProjectExclusionChange 非法路径返回原配置不改动', () => {
  const config = { excludedDirectories: ['src'], includedDirectories: [] }
  assert.equal(applyProjectExclusionChange(config, { action: 'exclude', relativePath: '../evil' }), config)
  assert.equal(applyProjectExclusionChange(config, { action: 'include', relativePath: '/abs' }), config)
})
