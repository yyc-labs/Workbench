import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const iconDir = path.join(resolveFromRepo('.'), 'icon', 'file-types')
const { INSTALLER_DEFAULT_EXTENSIONS, OPEN_WITH_ONLY_EXTENSIONS } = loadTsModule('src/core/electron/main/file-preview/fileAssociationRepair.ts')
const { ARTWORK_FAMILIES, buildFamilies, readArtworkEntries } = await import('../../script/file-type-icons/build.mjs')

const manifest = JSON.parse(readFileSync(path.join(iconDir, 'manifest.json'), 'utf8'))
const universe = [...new Set([...INSTALLER_DEFAULT_EXTENSIONS, ...OPEN_WITH_ONLY_EXTENSIONS])]
const families = buildFamilies(universe)

/** 把 ico 拆成「尺寸 → 图像字节」，用于逐档比对。 */
function readIcoEntries(buffer, file) {
  const entries = new Map()
  for (let index = 0; index < buffer.readUInt16LE(4); index += 1) {
    const at = 6 + index * 16
    const width = buffer[at] === 0 ? 256 : buffer[at]
    const length = buffer.readUInt32LE(at + 8)
    const offset = buffer.readUInt32LE(at + 12)
    assert.ok(offset + length <= buffer.length, `${file} 的 ${width}px 档数据越界`)
    entries.set(width, buffer.subarray(offset, offset + length))
  }
  return entries
}

/** 改了 fileIcon.ts 的品牌色 / 图形 / 后缀归属，但忘了重跑生成脚本时，这里会直接红。 */
test('manifest 与 fileIcon.ts 的族派生保持一致', () => {
  const expected = {}
  for (const family of families) {
    for (const extension of family.extensions) expected[extension] = `${family.name}.ico`
  }
  assert.deepEqual(manifest.extensions, expected)
})

test('每个族都落成了 ico，目录里也没有孤儿 ico', () => {
  const names = new Set(families.map((family) => `${family.name}.ico`))
  for (const family of families) {
    assert.ok(existsSync(path.join(iconDir, `${family.name}.ico`)), `${family.name}.ico 缺失：重跑 script/file-type-icons/build.mjs`)
  }
  assert.deepEqual(
    readdirSync(iconDir).filter((file) => file.endsWith('.ico') && !names.has(file)),
    [],
  )
})

test('ico 内嵌了 Windows 会用到的各档尺寸', () => {
  for (const family of families) {
    const buffer = readFileSync(path.join(iconDir, `${family.name}.ico`))
    assert.equal(buffer.readUInt16LE(2), 1, `${family.name}.ico 不是 icon 类型`)
    const count = buffer.readUInt16LE(4)
    const sizes = []
    for (let index = 0; index < count; index += 1) {
      const at = 6 + index * 16
      const width = buffer[at] === 0 ? 256 : buffer[at]
      const height = buffer[at + 1] === 0 ? 256 : buffer[at + 1]
      sizes.push(width)
      assert.equal(height, width, `${family.name}.ico 的宽高应当一致`)
      // 图像数据必须落在文件范围内，否则 Windows 读到越界就整条忽略。
      assert.ok(buffer.readUInt32LE(at + 12) + buffer.readUInt32LE(at + 8) <= buffer.length, `${family.name}.ico 数据越界`)
    }
    assert.deepEqual(
      sizes.sort((a, b) => b - a),
      [256, 48, 32, 24, 16],
    )
  }
})

/**
 * BMP 项的布局：40 字节 DIB 头之后必须紧跟像素数组，再接 AND 掩码。
 * 曾经像素写入位置多算了 40（头部被前置了一次），小图标整体错位成斜切、掩码尾部被截断；
 * 预览页看不出来，因为它用的是浏览器截图而不是 ico 里的这几档。
 */
test('BMP 档的像素数组与 AND 掩码布局正确', () => {
  for (const family of families) {
    const file = `${family.name}.ico`
    const buffer = readFileSync(path.join(iconDir, file))
    for (const [width, data] of readIcoEntries(buffer, file)) {
      if (data.subarray(0, 4).toString('hex') === '89504e47') continue
      assert.equal(data.readUInt32LE(0), 40, `${file} ${width}px 项不是 BITMAPINFOHEADER 开头`)
      assert.equal(data.readInt32LE(4), width, `${file} ${width}px 项宽度不符`)
      assert.equal(data.readInt32LE(8), width * 2, `${file} ${width}px 项 biHeight 应为高度的两倍（像素 + 掩码）`)
      const maskRowBytes = Math.ceil(width / 32) * 4
      assert.equal(data.length, 40 + width * width * 4 + maskRowBytes * width, `${file} ${width}px 项长度不对，像素或掩码有空隙`)
      for (let y = 0; y < width; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const alpha = data[40 + y * width * 4 + x * 4 + 3]
          const maskByte = data[40 + width * width * 4 + y * maskRowBytes + (x >> 3)]
          const bit = (maskByte >> (7 - (x % 8))) & 1
          assert.equal(bit, alpha === 0 ? 1 : 0, `${file} ${width}px 项 (${x},${y}) 的 AND 掩码与 alpha 不一致：像素数组偏移有误`)
        }
      }
    }
  }
})

/** 定稿美术族（md / yscene）：产物必须逐档等于 src 原稿，否则说明换了原稿却忘了重跑脚本。 */
test('定稿美术族的 ico 与 src 原稿逐档一致', () => {
  const artwork = families.filter((family) => ARTWORK_FAMILIES.has(family.name))
  assert.ok(artwork.length > 0, 'ARTWORK_FAMILIES 里的族必须仍在派生结果中')
  for (const family of artwork) {
    const produced = readIcoEntries(readFileSync(path.join(iconDir, `${family.name}.ico`)), `${family.name}.ico`)
    for (const entry of readArtworkEntries(family.name, manifest.sizes)) {
      assert.deepEqual(produced.get(entry.width), entry.data, `${family.name}.ico 的 ${entry.width}px 档与 src 原稿不一致：重跑 script/file-type-icons/build.mjs`)
    }
  }
})

test('兜底图标存在，未登记的后缀不会拿到空 DefaultIcon', () => {
  assert.ok(manifest.defaultIcon.endsWith('.ico'))
  assert.ok(existsSync(path.join(iconDir, manifest.defaultIcon)))
})
