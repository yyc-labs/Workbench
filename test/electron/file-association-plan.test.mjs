import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { PREVIEW_PROGID_PREFIX, INSTALLER_DEFAULT_EXTENSIONS, OPEN_WITH_ONLY_EXTENSIONS, FILE_TYPE_ICON_SEGMENTS, buildFileTypeIconPaths, buildOpenWithRegistryFile, buildStaleOpenWithRegistryFile, planFileAssociationSteps, readFileTypeIconManifest } =
  loadTsModule('src/core/electron/main/file-preview/fileAssociationRepair.ts')

const iconDir = path.join(resolveFromRepo('.'), ...FILE_TYPE_ICON_SEGMENTS)

const baseManifest = (overrides = {}) => ({
  exePath: 'C:\\Apps\\Workbench\\Workbench.exe',
  progIdPrefix: PREVIEW_PROGID_PREFIX,
  extensions: [...OPEN_WITH_ONLY_EXTENSIONS].sort(),
  maintenanceVersion: '1.0.0',
  updatedAt: 1,
  ...overrides,
})

test('planFileAssociationSteps bootstraps when no manifest exists', () => {
  const step = planFileAssociationSteps(null, { exePath: 'C:\\a\\Workbench.exe', appVersion: '1.0.0', extensions: OPEN_WITH_ONLY_EXTENSIONS })
  assert.equal(step.needsMaintenance, true)
  assert.equal(step.needsRegister, true)
  assert.deepEqual(step.staleExtensions, [])
})

test('planFileAssociationSteps is a no-op for the same version and exe path', () => {
  const step = planFileAssociationSteps(baseManifest(), {
    exePath: 'C:\\Apps\\Workbench\\Workbench.exe',
    appVersion: '1.0.0',
    extensions: OPEN_WITH_ONLY_EXTENSIONS,
  })
  assert.equal(step.needsMaintenance, false)
  assert.equal(step.needsRegister, false)
  assert.deepEqual(step.staleExtensions, [])
})

test('planFileAssociationSteps runs maintenance once per app version', () => {
  const step = planFileAssociationSteps(baseManifest(), {
    exePath: 'C:\\Apps\\Workbench\\Workbench.exe',
    appVersion: '1.0.1',
    extensions: OPEN_WITH_ONLY_EXTENSIONS,
  })
  assert.equal(step.needsMaintenance, true)
})

test('a version bump forces re-registration because the installer uninstalls the old version first', () => {
  // electron-builder 的 uninstallOldVersion 会在安装新版本前跑旧版卸载器，
  // 旧卸载器会把我们写的 ProgID / OpenWithProgids 全删掉；
  // 所以换版本时必须重新注册，否则升级后「打开方式」候选永久丢失。
  const step = planFileAssociationSteps(baseManifest(), {
    exePath: 'C:\\Apps\\Workbench\\Workbench.exe',
    appVersion: '1.0.1',
    extensions: OPEN_WITH_ONLY_EXTENSIONS,
  })
  assert.equal(step.needsRegister, true)
})

test('planFileAssociationSteps re-registers when the exe path moves', () => {
  const step = planFileAssociationSteps(baseManifest(), {
    exePath: 'D:\\Other\\Workbench.exe',
    appVersion: '1.0.0',
    extensions: OPEN_WITH_ONLY_EXTENSIONS,
  })
  assert.equal(step.needsRegister, true)
})

test('planFileAssociationSteps re-registers when the extension list shrinks', () => {
  const step = planFileAssociationSteps(baseManifest(), {
    exePath: 'C:\\Apps\\Workbench\\Workbench.exe',
    appVersion: '1.0.0',
    extensions: OPEN_WITH_ONLY_EXTENSIONS.filter((extension) => extension !== 'txt'),
  })
  assert.equal(step.needsRegister, true)
  assert.deepEqual(step.staleExtensions, ['txt'])
})

test('planFileAssociationSteps re-registers when the progId prefix is legacy', () => {
  const step = planFileAssociationSteps(baseManifest({ progIdPrefix: 'Workbench.' }), {
    exePath: 'C:\\Apps\\Workbench\\Workbench.exe',
    appVersion: '1.0.0',
    extensions: OPEN_WITH_ONLY_EXTENSIONS,
  })
  assert.equal(step.needsRegister, true)
})

test('buildOpenWithRegistryFile only writes OpenWithProgids, never the (Default) value', () => {
  const content = buildOpenWithRegistryFile('C:\\Apps\\Workbench\\Workbench.exe', ['txt', 'css'])
  assert.match(content, new RegExp(`\\[HKEY_CURRENT_USER\\\\Software\\\\Classes\\\\${PREVIEW_PROGID_PREFIX}\\.txt\\]`))
  assert.match(content, /\[HKEY_CURRENT_USER\\Software\\Classes\\\.txt\\OpenWithProgids\]/)
  // 抢默认的写法是直接给 .txt 键本身赋值；这份文件里绝不能出现 .txt 的独立小节。
  assert.doesNotMatch(content, /\[HKEY_CURRENT_USER\\Software\\Classes\\\.txt\]\r?\n/)
  // .reg 文件里 exe 路径的 \ 会被转义成 \\、引号写作 \"，这是 reg 语法的正常形式。
  assert.match(content, /Workbench\.exe\\" \\"%1/)
})

test('buildOpenWithRegistryFile de-duplicates and sorts extensions', () => {
  const content = buildOpenWithRegistryFile('C:\\w.exe', ['css', 'txt', 'css'])
  const txtIndex = content.indexOf(`${PREVIEW_PROGID_PREFIX}.txt]`)
  const cssIndex = content.indexOf(`${PREVIEW_PROGID_PREFIX}.css]`)
  assert.ok(cssIndex > 0 && txtIndex > cssIndex, 'extensions should be sorted deterministically')
  assert.equal(content.split(`${PREVIEW_PROGID_PREFIX}.css]`).length, 2)
})

test('buildStaleOpenWithRegistryFile emits value deletions for every prefix', () => {
  const content = buildStaleOpenWithRegistryFile(['txt'], ['Workbench.', PREVIEW_PROGID_PREFIX])
  assert.match(content, /"Workbench\.txt"=-/)
  assert.match(content, new RegExp(`"${PREVIEW_PROGID_PREFIX}\\.txt"=-`))
})

test('installer defaults stay out of the open-with-only list', () => {
  for (const extension of INSTALLER_DEFAULT_EXTENSIONS) {
    assert.equal(OPEN_WITH_ONLY_EXTENSIONS.includes(extension), false, `${extension} 由安装器注册默认关联，不应该同时出现在只登记候选的清单里`)
  }
})

test('open-with-only list carries no duplicates', () => {
  assert.equal(new Set(OPEN_WITH_ONLY_EXTENSIONS).size, OPEN_WITH_ONLY_EXTENSIONS.length)
})

test('buildOpenWithRegistryFile points DefaultIcon at the per-type icon when given', () => {
  const content = buildOpenWithRegistryFile('C:\\Apps\\Workbench\\Workbench.exe', ['txt'], { txt: 'C:\\Apps\\Workbench\\resources\\icon\\file-types\\text.ico' })
  const defaultIconLine = content.split('\r\n').find((line) => line.includes('DefaultIcon'))
  assert.ok(defaultIconLine, 'ProgID 必须有 DefaultIcon 小节')
  const body = content.split('\r\n')[content.split('\r\n').indexOf(defaultIconLine) + 1]
  assert.match(body, /text\.ico\\",0"$/)
  assert.doesNotMatch(body, /Workbench\.exe/, '给了类型图标时不应再指向 exe')
})

test('buildOpenWithRegistryFile falls back to the exe icon without icon paths', () => {
  const content = buildOpenWithRegistryFile('C:\\Apps\\Workbench\\Workbench.exe', ['txt'])
  assert.match(content, /DefaultIcon\]\r?\n@="\\"C:\\\\Apps\\\\Workbench\\\\Workbench\.exe\\",0"/)
})

test('every registered extension ships a resolvable type icon', () => {
  const manifest = readFileTypeIconManifest(path.join(iconDir, 'manifest.json'))
  assert.ok(manifest, 'icon/file-types/manifest.json 必须存在且可读（由 script/file-type-icons/build.mjs 生成）')
  for (const extension of [...OPEN_WITH_ONLY_EXTENSIONS, ...INSTALLER_DEFAULT_EXTENSIONS]) {
    const file = manifest.extensions[extension] ?? manifest.defaultIcon
    assert.ok(file, `${extension} 在 manifest 里没有对应图标，Windows 会显示空白页图标`)
    assert.ok(existsSync(path.join(iconDir, file)), `${extension} 指向的 ${file} 不在仓库里`)
  }
})

test('buildFileTypeIconPaths skips missing files and uses the default icon', () => {
  const manifest = readFileTypeIconManifest(path.join(iconDir, 'manifest.json'))
  const iconPaths = buildFileTypeIconPaths({ iconDir, manifest, extensions: ['txt', 'not-a-real-extension'] })
  assert.match(iconPaths.txt, /text\.ico$/)
  assert.match(iconPaths['not-a-real-extension'], new RegExp(`${manifest.defaultIcon.replace('.', '\\.')}$`), '未识别后缀要落到兜底图标')
  assert.deepEqual(buildFileTypeIconPaths({ iconDir: path.join(iconDir, 'nope'), manifest, extensions: ['txt'] }), {}, '图标文件不存在时宁可不写，也不能指向空路径')
  assert.deepEqual(buildFileTypeIconPaths({ iconDir, manifest: null, extensions: ['txt'] }), {}, '清单缺失时整体回退 exe 图标')
})

test('readFileTypeIconManifest tolerates a missing manifest', () => {
  assert.equal(readFileTypeIconManifest(path.join(iconDir, 'no-such-manifest.json')), null)
})
