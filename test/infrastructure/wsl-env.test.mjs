import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { toWslPath, toWindowsPath, parseWslDistroList } = loadTsModule('src/core/infrastructure/environment/wsl.ts')
const { createWindowsEnvironment } = loadTsModule('src/core/infrastructure/environment/windows.ts')
const { isWithinRoot, escapesRoot } = loadTsModule('src/core/shared/pathContainment.ts')

test('toWslPath converts drive paths and UNC, passes posix through', () => {
  assert.equal(toWslPath('D:\\tools\\x'), '/mnt/d/tools/x')
  assert.equal(toWslPath('C:/Users/me/proj'), '/mnt/c/Users/me/proj')
  assert.equal(toWslPath('//wsl.localhost/Ubuntu/home/u/p'), '/home/u/p')
  assert.equal(toWslPath('//wsl$/Ubuntu/etc'), '/etc')
  assert.equal(toWslPath('/mnt/d/already'), '/mnt/d/already')
})

test('toWindowsPath converts /mnt/x back, leaves native linux paths alone', () => {
  assert.equal(toWindowsPath('/mnt/c/Users/me'), 'C:\\Users\\me')
  assert.equal(toWindowsPath('/home/u/x'), '/home/u/x')
})

test('parseWslDistroList decodes UTF-16LE and UTF-8 (with BOM) alike', () => {
  const utf16 = Buffer.from('Ubuntu\r\nDebian\r\n', 'utf16le')
  assert.deepEqual(parseWslDistroList(utf16), ['Ubuntu', 'Debian'])
  const utf8 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Ubuntu-24.04\r\n', 'utf8')])
  assert.deepEqual(parseWslDistroList(utf8), ['Ubuntu-24.04'])
})

test('windows environment fs roundtrip + sha256 + glob', async () => {
  const env = createWindowsEnvironment()
  assert.match(env.id, /^windows|^wsl:/)
  const dir = mkdtempSync(join(tmpdir(), 'yw-env-')).replace(/\\/g, '/')
  try {
    await env.fs.mkdir(`${dir}/sub`)
    await env.fs.writeFile(`${dir}/sub/a.md`, 'hello')
    assert.equal(await env.fs.exists(`${dir}/sub/a.md`), true)
    assert.equal(await env.fs.readFile(`${dir}/sub/a.md`), 'hello')
    assert.equal(await env.fs.isDirectory(`${dir}/sub`), true)
    const entries = await env.fs.listDir(dir)
    assert.deepEqual(
      entries.map((e) => e.name),
      ['sub'],
    )
    const found = await env.fs.glob(dir)
    assert.ok(found.includes('sub/a.md'))
    const hash = await env.fs.sha256(`${dir}/sub/a.md`)
    assert.match(hash, /^[0-9a-f]{64}$/)
    await env.fs.removeTree(dir)
    assert.equal(await env.fs.exists(dir), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('run executes argv-style commands without shell interpolation', async () => {
  const env = createWindowsEnvironment()
  const result = await env.run(process.execPath, ['-e', 'console.log("echo " + process.argv[1])', '$not-shell'])
  assert.equal(result.code, 0)
  assert.equal(result.stdout.trim(), 'echo $not-shell')
})

test('path containment is separator-insensitive', () => {
  assert.equal(isWithinRoot('C:/proj', 'C:/proj/a/b.md'), true)
  assert.equal(isWithinRoot('C:/proj', 'C:/proj'), true)
  assert.equal(isWithinRoot('C:/proj', 'C:/other/a.md'), false)
  assert.equal(escapesRoot('C:/proj', 'C:/../Windows'), true)
})
