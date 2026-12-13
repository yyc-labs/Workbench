import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const {
  ProjectFileServiceError,
  byteOffsetToUtf16Index,
  createRgExcludeGlobs,
  filterListedFilePaths,
  fuzzyPathMatch,
  inferLanguageFromPath,
  inferPreviewKindFromPath,
  normalizeContentSearchIncludeGlobs,
  normalizeImageExtension,
  normalizeListedRelativePath,
  normalizeRelativeInput,
  resolveDirectoryExclusion,
  shouldSkipListedFilePath,
  validateRelativePathLooksSafe,
} = loadTsModule('src/core/electron/main/project-file/shared.ts')

function createExclusions(overrides = {}) {
  return {
    directories: new Set(['node_modules', 'dist', 'build']),
    files: new Set(['.DS_Store']),
    projectExcludedDirectories: new Set(),
    projectIncludedDirectories: new Set(),
    ...overrides,
  }
}

test('byteOffsetToUtf16Index 将 rg 的字节偏移转换为字符索引', () => {
  // 中文占 3 字节：'abc' 的字节偏移 6 对应字符索引 2。
  assert.equal(byteOffsetToUtf16Index('中文abc测试', 6), 2)
  assert.equal(byteOffsetToUtf16Index('中文abc测试', 9), 5)
  // 纯 ASCII 行字节偏移即字符索引。
  assert.equal(byteOffsetToUtf16Index('const bot = 1', 6), 6)
  // emoji 为代理对：按 UTF-16 索引计（'😀' 占 4 字节 / 2 个 UTF-16 单元）。
  assert.equal(byteOffsetToUtf16Index('😀bot', 4), 2)
  // 越界与非有限值收敛到边界。
  assert.equal(byteOffsetToUtf16Index('中文abc', 999), 5)
  assert.equal(byteOffsetToUtf16Index('中文abc', 0), 0)
  assert.equal(byteOffsetToUtf16Index('中文abc', -3), 0)
  assert.equal(byteOffsetToUtf16Index('中文abc', Number.NaN), 0)
})

test('normalizeRelativeInput accepts safe relative paths and rejects traversal or absolute paths', () => {
  assert.equal(normalizeRelativeInput(' ./src\\pages//Home.tsx '), 'src/pages/Home.tsx')
  assert.throws(() => normalizeRelativeInput(''), ProjectFileServiceError)
  assert.throws(() => normalizeRelativeInput('../secrets.env'), /Path traversal/)
  assert.throws(() => normalizeRelativeInput('/etc/passwd'), /Absolute paths/)
  assert.throws(() => validateRelativePathLooksSafe('C:\\Users\\me\\secret.txt'), /Windows absolute paths/)
})

test('normalizeListedRelativePath and filterListedFilePaths remove unsafe or excluded project entries', () => {
  assert.equal(normalizeListedRelativePath('src\\main.ts'), 'src/main.ts')
  assert.equal(normalizeListedRelativePath('../outside.ts'), null)
  assert.equal(normalizeListedRelativePath('/absolute.ts'), null)

  assert.equal(shouldSkipListedFilePath('src/main.ts'), false)
  assert.equal(shouldSkipListedFilePath('node_modules/pkg/index.js'), true)
  assert.equal(shouldSkipListedFilePath('.DS_Store'), true)

  const result = filterListedFilePaths(['src/main.ts', 'node_modules/pkg/index.js', 'a/b/c/d/e/f/g/h/i/deep.ts', 'docs/guide.md'])
  assert.deepEqual(result.acceptedPaths, ['src/main.ts', 'docs/guide.md'])
  assert.equal(result.skippedFiles, 2)
})

test('filterListedFilePaths honors custom maxFiles and keeps the default cap', () => {
  const paths = ['a.ts', 'b.ts', 'c.ts', 'd.ts']
  assert.deepEqual(filterListedFilePaths(paths, undefined, 2).acceptedPaths, ['a.ts', 'b.ts'])
  assert.deepEqual(filterListedFilePaths(paths, undefined, 100).acceptedPaths, paths)
  assert.deepEqual(filterListedFilePaths(paths).acceptedPaths, paths) // 默认 MAX_TREE_FILES，行为不回归
})

test('project file helpers normalize image extensions, search globs, and fuzzy path matches', () => {
  assert.equal(normalizeImageExtension('.jpeg'), 'jpg')
  assert.equal(normalizeImageExtension('bad/ext'), 'png')
  assert.deepEqual(normalizeContentSearchIncludeGlobs([' **/*.ts ', '', '**/*.ts', null, '**/*.tsx']), ['**/*.ts', '**/*.tsx'])
  assert.equal(fuzzyPathMatch('cwp', 'src/core/renderer/pages/code/CodeWorkspacePanel.tsx'), true)
  assert.equal(fuzzyPathMatch('zzzz', 'src/core/renderer/pages/code/CodeWorkspacePanel.tsx'), false)
})

test('.yscene 走文本读取链路并按 json 高亮，模块 SVG 仍是独立图片预览', () => {
  assert.equal(inferPreviewKindFromPath('docs/examples/yscene/architecture.yscene'), 'yscene')
  assert.equal(inferLanguageFromPath('docs/examples/yscene/architecture.yscene'), 'json')
  assert.equal(inferPreviewKindFromPath('docs/examples/yscene/modules/renderer.svg'), 'image')
  assert.equal(inferPreviewKindFromPath('package.json'), 'text')
})

test('resolveDirectoryExclusion 仅命中全局名字时标记 global', () => {
  const exclusions = createExclusions()
  assert.deepEqual(resolveDirectoryExclusion('node_modules', 'node_modules', exclusions), { excluded: true, source: 'global' })
  assert.deepEqual(resolveDirectoryExclusion('src', 'src', exclusions), { excluded: false })
  // 祖先段命中全局名单：a/node_modules 也算排除（任意深度按名字）。
  assert.deepEqual(resolveDirectoryExclusion('node_modules', 'a/node_modules', exclusions), { excluded: true, source: 'global' })
})

test('resolveDirectoryExclusion 项目 include 压过全局同名排除（含子树）', () => {
  const exclusions = createExclusions({ projectIncludedDirectories: new Set(['build']) })
  // 自身路径命中 include 且全局按名字会排除 → 标记 projectIncluded（右键可撤销的放行 override）。
  assert.deepEqual(resolveDirectoryExclusion('build', 'build', exclusions), { excluded: false, projectIncluded: true })
  // 祖先 include 带出的可见不算该节点自身的 override。
  assert.deepEqual(resolveDirectoryExclusion('src', 'build/src', exclusions), { excluded: false })
  // 不扩散到其他同名目录：别的 build 仍按全局名字排除。
  assert.deepEqual(resolveDirectoryExclusion('build', 'packages/app/build', exclusions), { excluded: true, source: 'global' })
  // 全局名单并不排除它时，include 条目只是冗余配置，不提供撤销入口。
  assert.deepEqual(resolveDirectoryExclusion('src', 'src', createExclusions({ projectIncludedDirectories: new Set(['src']) })), { excluded: false })
})

test('resolveDirectoryExclusion 项目排除标记 project', () => {
  const exclusions = createExclusions({ projectExcludedDirectories: new Set(['src/generated']) })
  assert.deepEqual(resolveDirectoryExclusion('generated', 'src/generated', exclusions), { excluded: true, source: 'project' })
  assert.deepEqual(resolveDirectoryExclusion('sub', 'src/generated/sub', exclusions), { excluded: true, source: 'project' })
  assert.deepEqual(resolveDirectoryExclusion('other', 'src/other', exclusions), { excluded: false })
})

test('resolveDirectoryExclusion 项目规则按最长路径命中（更具体优先）', () => {
  const exclusions = createExclusions({
    projectIncludedDirectories: new Set(['build']),
    projectExcludedDirectories: new Set(['build/cache']),
  })
  assert.deepEqual(resolveDirectoryExclusion('cache', 'build/cache', exclusions), { excluded: true, source: 'project' })
  assert.deepEqual(resolveDirectoryExclusion('src', 'build/src', exclusions), { excluded: false })
})

test('shouldSkipListedFilePath / createRgExcludeGlobs 遵循项目级 include 与 exclude', () => {
  const exclusions = createExclusions({ projectIncludedDirectories: new Set(['build']), projectExcludedDirectories: new Set(['src/gen']) })
  assert.equal(shouldSkipListedFilePath('build/app/main.ts', exclusions), false)
  assert.equal(shouldSkipListedFilePath('src/gen/api.ts', exclusions), true)
  assert.equal(shouldSkipListedFilePath('dist/app.js', exclusions), true)

  const globs = createRgExcludeGlobs(exclusions)
  // include 覆盖的全局名不再生成粗排除 glob（否则 rg 直接不返回这些文件）。
  assert.equal(globs.includes('!build/**'), false)
  assert.equal(globs.includes('!**/build/**'), false)
  // 其他全局名单与项目排除仍生成排除 glob。
  assert.ok(globs.includes('!**/node_modules/**'))
  assert.ok(globs.includes('!src/gen/**'))
})

test('createRgExcludeGlobs 放弃覆盖了项目 include 的祖先排除 glob', () => {
  const exclusions = createExclusions({
    projectIncludedDirectories: new Set(['build/keep']),
    projectExcludedDirectories: new Set(['build']),
  })
  const globs = createRgExcludeGlobs(exclusions)
  assert.equal(globs.includes('!build/**'), false)
  assert.equal(globs.includes('!**/build/**'), false)
})
