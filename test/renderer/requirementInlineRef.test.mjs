import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { inlineRefChip, inlineRefColorKeys, inlineRefFullPath, inlineRefIconKey, parseInlineRefs, requirementFileLink, toRequirementPrompt } = loadTsModule('src/core/renderer/pages/requirements/requirement.inlineRef.ts')

const FILE_REF = '[src/a.ts](src/a.ts)'
const DIR_REF = '[docs/](docs/)'
const IMAGE_REF = '![.attachments/x.png](./.attachments/x.png)'

test('parseInlineRefs 只认我们生成的那两种引用形态', () => {
  const body = `先看 ${FILE_REF}，再看 ${DIR_REF}，配图 ${IMAGE_REF}`
  const tokens = parseInlineRefs(body)
  assert.deepEqual(
    tokens.map((token) => token.kind),
    ['file', 'directory', 'image'],
  )
  for (const token of tokens) assert.equal(body.slice(token.start, token.end), token.text)
  assert.equal(tokens[0].relativePath, 'src/a.ts')
  assert.equal(tokens[0].label, 'a.ts')
  assert.equal(tokens[1].relativePath, 'docs')
  assert.equal(tokens[2].relativePath, '.attachments/x.png')

  // 用户手写的普通链接不算引用标识
  assert.deepEqual(parseInlineRefs('参考 [官方文档](https://example.com/docs) 与 [别的名](src/a.ts)'), [])
  assert.deepEqual(parseInlineRefs('图片走网络 ![x](https://example.com/x.png) 也忽略'), [])
})

test('requirementFileLink 生成的标识能被解析回来（写读同一套形状）', () => {
  for (const kind of ['file', 'directory']) {
    const link = requirementFileLink('src/nested/', kind)
    const [token] = parseInlineRefs(link)
    assert.ok(token, link)
    assert.equal(token.kind, kind === 'directory' ? 'directory' : 'file')
    assert.equal(token.text, link)
  }
  assert.equal(requirementFileLink('  '), '')
})

test('toRequirementPrompt 去掉图片、把路径标识退化成纯路径', () => {
  const body = `登录失败\n${FILE_REF}\n配图 ${IMAGE_REF}\n\n\n目录 ${DIR_REF}`
  assert.equal(toRequirementPrompt(body), '登录失败\nsrc/a.ts\n配图\n\n目录 docs/')

  // 普通链接与图片以外的文本原样保留
  assert.equal(toRequirementPrompt('看 [文档](https://example.com/a) 就好'), '看 [文档](https://example.com/a) 就好')
})

test('inlineRefIconKey 按后缀族给图标，和颜色无关', () => {
  const iconOf = (path, kind) => {
    // 引用标识生成时 label 与 target 恒等，目录两边都带尾斜杠
    const target = kind === 'directory' ? `${path}/` : path
    return inlineRefIconKey(parseInlineRefs(`[${target}](${target})`)[0])
  }
  assert.equal(iconOf('src/a.ts'), 'code')
  assert.equal(iconOf('main.rs'), 'code')
  assert.equal(iconOf('styles/app.scss'), 'style')
  assert.equal(iconOf('config/settings.json'), 'data')
  assert.equal(iconOf('docs/readme.md'), 'doc')
  assert.equal(iconOf('notes.txt'), 'doc')
  assert.equal(iconOf('Makefile'), 'file')
  assert.equal(iconOf('bin/app.bin'), 'file')
  assert.equal(iconOf('assets/logo.svg'), 'image')
  assert.equal(inlineRefIconKey(parseInlineRefs(IMAGE_REF)[0]), 'image')
  assert.equal(iconOf('docs', 'directory'), 'folder')
})

test('inlineRefChip / inlineRefFullPath 只留末段名，完整路径交给 tip', () => {
  assert.deepEqual(inlineRefChip(parseInlineRefs(FILE_REF)[0]), { name: 'a', suffix: '.ts' })
  assert.deepEqual(inlineRefChip(parseInlineRefs(DIR_REF)[0]), { name: 'docs', suffix: '' })
  assert.deepEqual(inlineRefChip(parseInlineRefs(IMAGE_REF)[0]), { name: 'x', suffix: '.png' })
  assert.deepEqual(inlineRefChip(parseInlineRefs('[Makefile](Makefile)')[0]), { name: 'Makefile', suffix: '' })

  assert.equal(inlineRefFullPath(parseInlineRefs(FILE_REF)[0]), 'src/a.ts')
  assert.equal(inlineRefFullPath(parseInlineRefs(DIR_REF)[0]), 'docs/')
})

test('inlineRefColorKeys 同文件恒定、相邻不重色', () => {
  const palette = new Set(['azure', 'teal', 'amber', 'violet', 'slate'])
  const many = Array.from({ length: 40 }, (_, i) => `[src/f${i}.ts](src/f${i}.ts)`).join(' ')
  const colors = inlineRefColorKeys(parseInlineRefs(many))
  assert.equal(colors.length, 40)
  for (const color of colors) assert.ok(palette.has(color))
  for (let i = 1; i < colors.length; i += 1) assert.notEqual(colors[i], colors[i - 1], `第 ${i} 枚和上一枚撞色`)

  // 稳定：同一份正文两次分配结果一致，不会每次渲染跳色
  assert.deepEqual(colors, inlineRefColorKeys(parseInlineRefs(many)))

  // 同一枚文件连写两次也会错开
  const twice = inlineRefColorKeys(parseInlineRefs(`${FILE_REF}${FILE_REF}${FILE_REF}`))
  assert.equal(twice.length, 3)
  assert.notEqual(twice[0], twice[1])
  assert.notEqual(twice[1], twice[2])
})
