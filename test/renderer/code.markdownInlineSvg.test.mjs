import assert from 'node:assert/strict'
import test from 'node:test'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { remarkInlineSvg } = loadTsModule('src/core/renderer/pages/code/code.markdownInlineSvg.ts')

async function parseWithInlineSvg(source) {
  const processor = unified().use(remarkParse).use(remarkInlineSvg)
  const tree = processor.parse(source)
  return processor.run(tree, { value: source })
}

// remark 不把 <svg> 视为块级 html，标签会被解析进 paragraph 的子节点，因此需递归收集
function collectImages(node) {
  const found = node.type === 'image' ? [node] : []
  for (const child of node.children ?? []) found.push(...collectImages(child))
  return found
}

test('remarkInlineSvg converts a standalone inline svg into an image node with a data url', async () => {
  const source = ['Text before', '', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>', '', 'Text after'].join('\n')

  const tree = await parseWithInlineSvg(source)
  const images = collectImages(tree)
  assert.equal(images.length, 1)
  assert.ok(images[0].url.startsWith('data:image/svg+xml,'))
  assert.ok(decodeURIComponent(images[0].url).includes('<circle'))
})

test('remarkInlineSvg splits multiple svg elements out of a single html run', async () => {
  const source = '<svg><rect/></svg>caption text<svg><line/></svg>'

  const tree = await parseWithInlineSvg(source)
  const images = collectImages(tree)
  assert.equal(images.length, 2)
})

test('remarkInlineSvg converts inline svg nested in a paragraph', async () => {
  const source = 'before <svg viewBox="0 0 2 2"><path d="M0 0"/></svg> after'

  const tree = await parseWithInlineSvg(source)
  const paragraph = tree.children.find((node) => node.type === 'paragraph')
  assert.ok(paragraph)
  const image = paragraph.children.find((node) => node.type === 'image')
  assert.ok(image)
  assert.ok(image.url.startsWith('data:image/svg+xml,'))
})

test('remarkInlineSvg leaves html without svg untouched', async () => {
  const source = '<div>plain html</div>'

  const tree = await parseWithInlineSvg(source)
  assert.equal(tree.children[0]?.type, 'html')
})

test('remarkInlineSvg ignores svg markup hidden inside html comments', async () => {
  const source = '<!-- <svg><circle/></svg> -->'

  const tree = await parseWithInlineSvg(source)
  assert.equal(tree.children[0]?.type, 'html')
})
