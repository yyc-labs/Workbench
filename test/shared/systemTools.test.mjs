import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const {
  buildSystemToolCandidatePaths,
  expandSystemToolInput,
  extractSystemToolVersion,
  findSystemToolDescriptor,
  isSystemToolId,
  isSystemToolSupported,
  normalizeSystemToolPath,
  normalizeSystemToolPaths,
  summarizeSystemToolOutput,
  systemToolExecutable,
  systemToolInstallGuide,
  systemToolTestMode,
  systemToolVersionArgs,
} = loadTsModule('src/core/shared/systemTools.ts')

test('normalizeSystemToolPath trims blanks and pasted quotes', () => {
  assert.equal(normalizeSystemToolPath('  "C:\\Program Files\\PowerShell\\7\\pwsh.exe"  '), 'C:\\Program Files\\PowerShell\\7\\pwsh.exe')
  assert.equal(normalizeSystemToolPath("'C:\\bin\\git.exe'"), 'C:\\bin\\git.exe')
  assert.equal(normalizeSystemToolPath('   '), undefined)
  assert.equal(normalizeSystemToolPath(undefined), undefined)
  assert.equal(normalizeSystemToolPath(42), undefined)
})

test('normalizeSystemToolPaths keeps known ids only and drops empty values', () => {
  const normalized = normalizeSystemToolPaths({
    pwsh: ' C:\\tools\\pwsh.exe ',
    git: '',
    'not-a-tool': 'C:\\x\\y.exe',
    ripgrep: 42,
    docker: 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
  })

  assert.deepEqual(normalized, {
    pwsh: 'C:\\tools\\pwsh.exe',
    docker: 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
  })
  assert.deepEqual(normalizeSystemToolPaths(null), {})
  assert.deepEqual(normalizeSystemToolPaths(['pwsh']), {})
})

test('expandSystemToolInput appends the executable for directory input', () => {
  assert.deepEqual(expandSystemToolInput('pwsh', 'C:\\Program Files\\PowerShell\\7', 'win32'), ['C:\\Program Files\\PowerShell\\7', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'])
  assert.deepEqual(expandSystemToolInput('git', 'C:\\tools\\git.exe', 'win32'), ['C:\\tools\\git.exe'])
  // 裸命令名原样交给 PATH
  assert.deepEqual(expandSystemToolInput('git', 'git', 'win32'), ['git'])
  assert.deepEqual(expandSystemToolInput('libreoffice', '/usr/lib/libreoffice/program/soffice', 'linux'), ['/usr/lib/libreoffice/program/soffice'])
  assert.deepEqual(expandSystemToolInput('pwsh', '', 'win32'), [])
})

test('expandSystemToolInput accepts a LibreOffice install directory', () => {
  const attempts = expandSystemToolInput('libreoffice', 'C:\\Program Files\\LibreOffice', 'win32')

  assert.ok(attempts.includes('C:\\Program Files\\LibreOffice\\program\\soffice.exe') || attempts.some((attempt) => attempt.endsWith('soffice.exe')))
})

test('buildSystemToolCandidatePaths covers common Windows install locations without PATH', () => {
  const env = {
    ProgramFiles: 'D:\\Program Files',
    'ProgramFiles(x86)': 'D:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\u',
    ProgramData: 'C:\\ProgramData',
  }

  assert.ok(buildSystemToolCandidatePaths('pwsh', 'win32', env).includes('D:\\Program Files\\PowerShell\\7\\pwsh.exe'))
  assert.ok(buildSystemToolCandidatePaths('pwsh', 'win32', env).includes('C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe'))
  assert.ok(buildSystemToolCandidatePaths('git', 'win32', env).includes('D:\\Program Files\\Git\\cmd\\git.exe'))
  assert.ok(buildSystemToolCandidatePaths('ripgrep', 'win32', env).includes('C:\\Users\\u\\.cargo\\bin\\rg.exe'))
  assert.ok(buildSystemToolCandidatePaths('libreoffice', 'win32', env).includes('D:\\Program Files\\LibreOffice\\program\\soffice.exe'))
  assert.ok(buildSystemToolCandidatePaths('windows-terminal', 'win32', env).includes('C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe'))
  assert.ok(buildSystemToolCandidatePaths('docker-desktop', 'win32', env).includes('D:\\Program Files\\Docker\\Docker\\Docker Desktop.exe'))
})

test('buildSystemToolCandidatePaths returns POSIX locations on mac/linux', () => {
  assert.ok(buildSystemToolCandidatePaths('git', 'linux', {}).includes('/usr/bin/git'))
  assert.ok(buildSystemToolCandidatePaths('ripgrep', 'darwin', {}).includes('/opt/homebrew/bin/rg'))
  assert.deepEqual(buildSystemToolCandidatePaths('windows-terminal', 'linux', {}), [])
})

test('descriptor helpers expose platform support and executable names', () => {
  assert.equal(systemToolExecutable('git', 'win32'), 'git.exe')
  assert.equal(systemToolExecutable('git', 'linux'), 'git')
  assert.equal(findSystemToolDescriptor('pwsh')?.id, 'pwsh')
  assert.equal(findSystemToolDescriptor('nope'), undefined)
  assert.equal(isSystemToolId('ripgrep'), true)
  assert.equal(isSystemToolId('nope'), false)
  assert.equal(isSystemToolSupported('windows-terminal', 'win32'), true)
  assert.equal(isSystemToolSupported('windows-terminal', 'linux'), false)
  assert.equal(isSystemToolSupported('git', 'linux'), true)
})

test('systemToolTestMode sends GUI tools to existence checks', () => {
  assert.equal(systemToolTestMode('git'), 'version')
  assert.equal(systemToolTestMode('ripgrep'), 'version') // 拉起会弹窗 / 开窗口 / 退出不可靠的工具，只验文件。
  assert.equal(systemToolTestMode('windows-terminal'), 'existence')
  assert.equal(systemToolTestMode('docker-desktop'), 'existence')
  assert.equal(systemToolTestMode('libreoffice'), 'existence')
  assert.equal(systemToolTestMode('docker'), 'version')
  assert.equal(systemToolTestMode('pwsh'), 'version')
  assert.deepEqual(systemToolVersionArgs('git'), ['--version'])
  assert.deepEqual(systemToolVersionArgs('docker-desktop'), [])
  assert.deepEqual(systemToolVersionArgs('libreoffice'), [])
})

test('extractSystemToolVersion picks the first non-empty line and clamps length', () => {
  assert.equal(extractSystemToolVersion('git version 2.51.0.windows.2\nbuild hook'), 'git version 2.51.0.windows.2')
  assert.equal(extractSystemToolVersion('\n\n  ripgrep   15.1.0  \n'), 'ripgrep 15.1.0')
  assert.equal(extractSystemToolVersion(''), null)
  assert.equal(extractSystemToolVersion(undefined), null)

  const long = extractSystemToolVersion('x'.repeat(600))
  assert.equal(long.length, 321)
  assert.ok(long.endsWith('…'))
})

test('summarizeSystemToolOutput merges streams and truncates', () => {
  assert.equal(summarizeSystemToolOutput(['out\r\nline', 'err']), 'out\nline\nerr')
  assert.equal(summarizeSystemToolOutput([undefined, '', null]), null)
  assert.equal(summarizeSystemToolOutput(['  ', null]), null)

  const long = summarizeSystemToolOutput(['y'.repeat(600)])
  assert.equal(long.length, 321)
  assert.ok(long.endsWith('…'))
})

test('systemToolInstallGuide returns per-platform commands and a homepage', () => {
  assert.deepEqual(systemToolInstallGuide('git', 'win32'), { homepage: 'https://git-scm.com/downloads', command: 'winget install --id Git.Git -e' })
  assert.equal(systemToolInstallGuide('git', 'darwin').command, 'brew install git')
  assert.equal(systemToolInstallGuide('git', 'linux').command, 'sudo apt install git')
  // win32-only 工具在其他平台没有命令，但下载页仍然可给。
  assert.deepEqual(systemToolInstallGuide('docker-desktop', 'linux'), { homepage: 'https://www.docker.com/products/docker-desktop/', command: null })
  // 每个描述符都必须有下载页，避免设置页出现空白安装行。
  for (const id of ['pwsh', 'windows-terminal', 'git', 'ripgrep', 'libreoffice', 'docker', 'docker-desktop']) {
    assert.match(systemToolInstallGuide(id, 'win32').homepage ?? '', /^https:\/\//)
    assert.ok(systemToolInstallGuide(id, 'win32').command)
  }
})
