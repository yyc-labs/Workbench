import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { PREVIEW_PROGID_PREFIX, INSTALLER_DEFAULT_EXTENSIONS, OPEN_WITH_ONLY_EXTENSIONS, buildOpenWithRegistryFile, buildStaleOpenWithRegistryFile, planFileAssociationSteps } = loadTsModule('src/core/electron/main/file-preview/fileAssociationRepair.ts')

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
