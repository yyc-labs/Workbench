import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { parseSceneManifest, collectSceneResources } = loadTsModule('src/core/renderer/pages/code/scene/scene.parser.ts')

const ENTRY = 'docs/scene/architecture.yscene'

function manifest(overrides = {}) {
  return {
    type: 'workbench-yscene',
    schemaVersion: 1,
    scene: { id: 'arch', layout: { mode: 'manual' } },
    modules: [
      { id: 'frontend', src: './modules/frontend.svg', viewBox: '0 0 100 100' },
      { id: 'unused', src: './modules/unused.svg', viewBox: '0 0 100 100' },
    ],
    instances: [{ id: 'fe', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 100, height: 100 } }],
    edges: [],
    interactions: [],
    ...overrides,
  }
}

function resourcesOf(overrides, input) {
  const result = parseSceneManifest({ manifest: manifest(overrides), sceneRelativePath: ENTRY })
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  return collectSceneResources(result.graph, ENTRY, input)
}

const asKeys = (resources) => resources.map((resource) => resource.kind + ':' + resource.path).sort()

test('五类依赖各自成条，路径已按声明文件归一化', () => {
  const resources = resourcesOf(
    {
      interactions: [
        { target: { instance: 'fe' }, event: 'click', action: 'open-inspector', payload: { document: './details/frontend.md' } },
        { target: { instance: 'fe' }, event: 'dblclick', action: 'navigate-to', payload: { scene: './flow.yscene' } },
        { target: { instance: 'fe' }, event: 'click', action: 'open-file', payload: { file: './notes.md' } },
        { target: { instance: 'fe' }, event: 'hover', action: 'show-tooltip', payload: { text: '只是提示，不引文件' } },
      ],
    },
    { includedFiles: [ENTRY, 'docs/scene/parts/modules.json'] },
  )
  assert.deepEqual(asKeys(resources), [
    'file-target:docs/scene/notes.md',
    'include:docs/scene/architecture.yscene',
    'include:docs/scene/parts/modules.json',
    'inspector-document:docs/scene/details/frontend.md',
    'module:docs/scene/modules/frontend.svg',
    'module:docs/scene/modules/unused.svg',
    'scene-target:docs/scene/flow.yscene',
  ])
  // 片段自己就是来源：没有「更上游的声明文件」可追
  const included = resources.find((resource) => resource.path === 'docs/scene/parts/modules.json')
  assert.deepEqual(included.declaredBy, ['docs/scene/parts/modules.json'])
})

test('同一文件被不同片段以同一类别引用：合并成一条，来源全保留', () => {
  const sources = {
    fileOf: (collection, index) => (collection === 'interactions' && index === 1 ? 'docs/scene/parts/interactions-b.json' : 'docs/scene/parts/interactions-a.json'),
  }
  const resources = resourcesOf(
    {
      interactions: [
        { target: { instance: 'fe' }, event: 'click', action: 'open-inspector', payload: { document: './details/frontend.md' } },
        { target: { instance: 'fe' }, event: 'contextmenu', action: 'open-inspector', payload: { document: './details/frontend.md' } },
      ],
    },
    { sources },
  )
  const docs = resources.filter((resource) => resource.kind === 'inspector-document')
  assert.equal(docs.length, 1)
  assert.deepEqual(docs[0].declaredBy, ['docs/scene/parts/interactions-a.json', 'docs/scene/parts/interactions-b.json'])
})

test('同一文件的不同类别不合并：模块与打开目标是两条', () => {
  const resources = resourcesOf({
    interactions: [{ target: { instance: 'fe' }, event: 'click', action: 'open-file', payload: { file: './modules/unused.svg' } }],
  })
  assert.deepEqual(asKeys(resources), ['file-target:docs/scene/modules/unused.svg', 'module:docs/scene/modules/frontend.svg', 'module:docs/scene/modules/unused.svg'])
})

test('清单不可用时仍能列出片段依赖，片段改动才有重解析入口', () => {
  const resources = collectSceneResources(null, ENTRY, { includedFiles: [ENTRY, 'docs/scene/parts/broken.json'] })
  assert.deepEqual(asKeys(resources), ['include:docs/scene/architecture.yscene', 'include:docs/scene/parts/broken.json'])
})
