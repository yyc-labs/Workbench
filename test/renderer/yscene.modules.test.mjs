import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { inferSceneModuleType, SCENE_MODULE_EXTENSIONS } = loadTsModule('src/core/domain/yscene/modules.ts')
const { parseSceneManifest } = loadTsModule('src/core/domain/yscene/parser.ts')
const { buildSceneTextModule } = loadTsModule('src/core/renderer/pages/code/scene/module/text-module.ts')

const SCENE_PATH = 'visualizations/architecture.yscene'

function manifestWithModule(module) {
  return {
    type: 'workbench-yscene',
    schemaVersion: 1,
    scene: { id: 'architecture', title: '系统架构图', layout: { mode: 'manual' } },
    modules: [module],
    instances: [{ id: 'main', module: module.id, position: { x: 100, y: 100 }, size: { width: 480, height: 260 } }],
  }
}

function parseModule(module) {
  return parseSceneManifest({ manifest: manifestWithModule(module), sceneRelativePath: SCENE_PATH })
}

test('module types are inferred from the file extension', () => {
  assert.deepEqual(Object.keys(SCENE_MODULE_EXTENSIONS), ['svg', 'text', 'mermaid'])
  assert.equal(inferSceneModuleType('visualizations/a/modules/node.svg'), 'svg')
  assert.equal(inferSceneModuleType('docs/notes.md'), 'text')
  assert.equal(inferSceneModuleType('docs/notes.MARKDOWN'), 'text')
  assert.equal(inferSceneModuleType('diagrams/flow.mmd'), 'mermaid')
  assert.equal(inferSceneModuleType('diagrams/flow.mermaid'), 'mermaid')
  assert.equal(inferSceneModuleType('assets/logo.png'), null)
  assert.equal(inferSceneModuleType('assets/noext'), null)
})

test('the parser resolves each module to an effective type, explicit declaration wins', () => {
  assert.equal(parseModule({ id: 'box', src: './architecture/modules/box.svg' }).graph.modules[0].type, 'svg')
  assert.equal(parseModule({ id: 'notes', src: './architecture/details/notes.md' }).graph.modules[0].type, 'text')
  assert.equal(parseModule({ id: 'flow', src: './architecture/diagrams/flow.mmd', type: 'mermaid' }).graph.modules[0].type, 'mermaid')
  // 后缀是 svg 但显式声明 text：注册表按声明走，推断只是缺省值。
  assert.equal(parseModule({ id: 'odd', src: './architecture/modules/odd.svg', type: 'text' }).graph.modules[0].type, 'text')
})

test('an unrecognizable module type warns instead of silently falling back', () => {
  const result = parseModule({ id: 'logo', src: './architecture/assets/logo.png' })
  assert.equal(result.graph.modules[0].type, 'svg')
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === 'module.type.unsupported' && diagnostic.level === 'warning'))
})

test('a recognized module type never emits the unsupported-type warning', () => {
  assert.deepEqual(parseModule({ id: 'notes', src: './architecture/details/notes.md' }).diagnostics, [])
})

test('text modules become a card plus one text row per wrapped line', () => {
  const built = buildSceneTextModule({ source: 'first line\nsecond line', title: 'Release notes' })
  assert.equal(built.viewBox, `0 0 ${built.width} ${built.height}`)
  assert.equal(built.width, 320)
  assert.ok(built.innerMarkup.includes('<rect class="scene-text-card"'))
  assert.ok(built.innerMarkup.includes('>Release notes</text>'))
  assert.equal(built.innerMarkup.match(/<text class="scene-text-body"/g).length, 2)
  assert.ok(built.innerMarkup.includes('>first line</text>'))
})

test('markdown modules render headings, lists and inline code as styled svg text', () => {
  const built = buildSceneTextModule({
    source: ['# Title', '', '- first **bold**', '- second `code`', '', '1. ordered'].join('\n'),
    title: 'Release notes',
  })
  assert.ok(built.innerMarkup.includes('<text class="scene-text-heading"'))
  assert.ok(built.innerMarkup.includes('>Title</text>'))
  assert.ok(built.innerMarkup.includes('<tspan class="scene-text-marker"'))
  assert.ok(built.innerMarkup.includes('<tspan class="scene-text-strong"'))
  assert.ok(built.innerMarkup.includes('<tspan class="scene-text-code"'))
  assert.ok(built.innerMarkup.includes('>ordered</tspan>'))
  assert.equal(built.innerMarkup.includes('#'), false)
  assert.equal(built.innerMarkup.includes('`'), false)
})

test('markdown code blocks preserve literal markup without parsing inline syntax', () => {
  const built = buildSceneTextModule({ source: '```md\n**not bold** <tag/>\n```', title: null })
  assert.ok(built.innerMarkup.includes('**not bold**'))
  assert.ok(built.innerMarkup.includes('&lt;tag/&gt;'))
  assert.equal(built.innerMarkup.includes('<tspan class="scene-text-strong"'), false)
})

test('text modules escape markup and never inject elements', () => {
  const built = buildSceneTextModule({ source: '<script>alert(1)</script> & <g/>', title: null })
  assert.ok(!built.innerMarkup.includes('<script'))
  assert.ok(built.innerMarkup.includes('&lt;script&gt;'))
  assert.ok(built.innerMarkup.includes('&amp;'))
})

test('text modules wrap long lines and hard-split oversized tokens', () => {
  const sentence = buildSceneTextModule({ source: 'word '.repeat(200), title: null })
  assert.ok(sentence.innerMarkup.match(/<tspan/g).length > 4)
  const singleToken = buildSceneTextModule({ source: 'x'.repeat(4000), title: null, width: 320 })
  const tokenLines = singleToken.innerMarkup.match(/<text class="scene-text-body"/g).length
  assert.ok(tokenLines > 1)
  assert.ok(tokenLines < 400, `expected character runs, got ${tokenLines} fragments`)
})

test('blank lines keep their row so paragraph breaks survive', () => {
  const built = buildSceneTextModule({ source: 'a\n\nb', title: null })
  assert.equal(built.innerMarkup.match(/<text class="scene-text-body"/g).length, 3)
})

test('oversized text files are truncated instead of filling the canvas', () => {
  const built = buildSceneTextModule({ source: Array.from({ length: 900 }, (_, index) => `line ${index}`).join('\n'), title: null })
  assert.equal(built.innerMarkup.match(/<text class="scene-text-body"/g).length, 240)
  assert.ok(built.innerMarkup.includes('>…</text>'))
})
