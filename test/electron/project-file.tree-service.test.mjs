import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stubElectronApp } from '../helpers/electron-app-stub.mjs'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

// tree-service reads config for file exclusions, which touches
// `app.getPath('userData')` — stub electron before the module graph loads.
stubElectronApp(mkdtempSync(join(tmpdir(), 'project-file-electron-')))

const { getProjectFileAutoLoadDecision, listProjectDirectoryFiles, listProjectFiles, searchProjectDirectories } = loadTsModule('src/core/electron/main/project-file/tree-service.ts')

test('listProjectFiles keeps directories lazy without probing descendants', async () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'project-file-tree-'))
  mkdirSync(join(projectPath, 'empty-dir'))
  mkdirSync(join(projectPath, 'nested-dir', 'child'), { recursive: true })
  writeFileSync(join(projectPath, 'nested-dir', 'child', 'index.ts'), 'export {}', 'utf8')

  const tree = await listProjectFiles(projectPath)
  const emptyDir = tree.nodes.find((node) => node.relativePath === 'empty-dir')
  const nestedDir = tree.nodes.find((node) => node.relativePath === 'nested-dir')

  assert.equal(tree.directoryRelativePath, null)
  assert.equal(emptyDir?.kind, 'directory')
  assert.equal(emptyDir?.isLoaded, false)
  assert.equal(emptyDir?.hasChildren, true)
  assert.equal(nestedDir?.kind, 'directory')
  assert.equal(nestedDir?.isLoaded, false)
  assert.equal(nestedDir?.hasChildren, true)

  const emptyDirChildren = await listProjectDirectoryFiles(projectPath, 'empty-dir')
  assert.deepEqual(emptyDirChildren.nodes, [])
})

test('getProjectFileAutoLoadDecision disables auto-load for large projects', async () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'project-file-autoload-'))
  for (let index = 0; index <= 4000; index += 1) {
    writeFileSync(join(projectPath, `file-${index}.ts`), 'export {}', 'utf8')
  }

  const decision = await getProjectFileAutoLoadDecision(projectPath)
  assert.equal(decision.shouldAutoLoad, false)
  assert.equal(decision.reason, 'large-project')
  assert.equal(decision.limit, 4000)
  assert.ok(decision.fileCountSample > decision.limit)
})

test('getProjectFileAutoLoadDecision keeps auto-load for small projects', async () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'project-file-autoload-small-'))
  writeFileSync(join(projectPath, 'index.ts'), 'export {}', 'utf8')
  writeFileSync(join(projectPath, 'README.md'), '# demo', 'utf8')

  const decision = await getProjectFileAutoLoadDecision(projectPath)
  assert.equal(decision.shouldAutoLoad, true)
  assert.equal(decision.reason, 'ok')
  assert.equal(decision.fileCountSample, 2)
})

// 清单缓存只在 ripgrep 列表路径写入；PATH 上没有 rg 时走目录扫描回退，不缓存，TTL 语义不适用。
const ripgrepOnPath = spawnSync('rg', ['--version'], { windowsHide: true }).status === 0

test('getProjectFileAutoLoadDecision rescans after cache TTL expiry', { skip: ripgrepOnPath ? false : 'ripgrep is not on PATH; the list cache is never written' }, async () => {
  const projectPath = mkdtempSync(join(tmpdir(), 'project-file-autoload-ttl-'))
  writeFileSync(join(projectPath, 'index.ts'), 'export {}', 'utf8')

  const first = await getProjectFileAutoLoadDecision(projectPath)
  assert.equal(first.fileCountSample, 1)

  // 缓存 TTL 内的第二次决策应命中缓存，看不到新增文件。
  writeFileSync(join(projectPath, 'extra.ts'), 'export {}', 'utf8')
  const cached = await getProjectFileAutoLoadDecision(projectPath)
  assert.equal(cached.fileCountSample, 1)

  // 快进系统时间越过 TTL（PROJECT_FILE_LIST_CACHE_TTL_MS = 15s）后应重新扫描。
  const realNow = Date.now
  try {
    Date.now = () => realNow() + 20_000
    const rescanned = await getProjectFileAutoLoadDecision(projectPath)
    assert.equal(rescanned.fileCountSample, 2)
  } finally {
    Date.now = realNow
  }
})

function createSearchProjectFixture() {
  const projectPath = mkdtempSync(join(tmpdir(), 'project-file-dir-search-'))
  mkdirSync(join(projectPath, 'src', 'components'), { recursive: true })
  mkdirSync(join(projectPath, 'src', 'utils'), { recursive: true })
  mkdirSync(join(projectPath, 'docs'), { recursive: true })
  mkdirSync(join(projectPath, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(projectPath, 'src', 'components', 'Button.tsx'), 'export {}', 'utf8')
  writeFileSync(join(projectPath, 'src', 'utils', 'helpers.ts'), 'export {}', 'utf8')
  writeFileSync(join(projectPath, 'docs', 'guide.md'), '# guide', 'utf8')
  writeFileSync(join(projectPath, 'README.md'), '# demo', 'utf8')
  writeFileSync(join(projectPath, 'node_modules', 'pkg', 'index.js'), 'module.exports = {}', 'utf8')
  return projectPath
}

const dirSearchPaths = (matches) => matches.map((node) => node.relativePath)

test('searchProjectDirectories derives folders from the file list with directory kind and name-only matching', async () => {
  const projectPath = createSearchProjectFixture()
  const matches = await searchProjectDirectories(projectPath, 'utils')
  assert.deepEqual(dirSearchPaths(matches), ['src/utils'])
  assert.equal(matches[0].kind, 'directory')
  assert.equal(matches[0].name, 'utils')

  // 只匹配目录名本身（用户 2026-10-22 要求）：'src' 只命中名为 src 的目录，不按路径波及子目录。
  assert.deepEqual(dirSearchPaths(await searchProjectDirectories(projectPath, 'src')), ['src'])
  // 子序列模糊：'cmp' 命中 components。
  assert.deepEqual(dirSearchPaths(await searchProjectDirectories(projectPath, 'cmp')), ['src/components'])
})

test('searchProjectDirectories scopes to the right-clicked folder subtree and excludes the scope root', async () => {
  const projectPath = createSearchProjectFixture()
  // 范围根自身不算「子目录」：scoped 搜索只命中范围内的目录。
  assert.deepEqual(dirSearchPaths(await searchProjectDirectories(projectPath, 'compo', 'src')), ['src/components'])
  // docs 子树内搜 utils：无结果。
  assert.deepEqual(await searchProjectDirectories(projectPath, 'utils', 'docs'), [])
})

test('searchProjectDirectories skips excluded directories and rejects unsafe scope', async () => {
  const projectPath = createSearchProjectFixture()
  // node_modules 内容被排除清单过滤，派生的目录集合里不会有它。
  assert.deepEqual(await searchProjectDirectories(projectPath, 'node'), [])

  await assert.rejects(() => searchProjectDirectories(projectPath, 'src', '../outside'), /Path traversal/)
  await assert.rejects(() => searchProjectDirectories(projectPath, 'src', 'README.md'), /not a directory/)
})

test('searchProjectDirectories returns empty for blank query', async () => {
  const projectPath = createSearchProjectFixture()
  assert.deepEqual(await searchProjectDirectories(projectPath, '   '), [])
})
