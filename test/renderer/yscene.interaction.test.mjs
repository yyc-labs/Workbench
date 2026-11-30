import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { matchSceneInteractions, sceneRelatedInstanceIds, sceneHitKey } = loadTsModule('src/core/renderer/pages/code/scene/scene.interaction.ts')
const { parseSceneManifest } = loadTsModule('src/core/renderer/pages/code/scene/scene.parser.ts')

const SCENE_PATH = 'visualizations/architecture.yscene'

const MANIFEST = {
  type: 'workbench-yscene',
  schemaVersion: 1,
  scene: { id: 'architecture', layout: { mode: 'manual' } },
  modules: [
    { id: 'frontend', src: './architecture/modules/frontend.svg', viewBox: '0 0 480 260' },
    { id: 'backend', src: './architecture/modules/backend.svg', viewBox: '0 0 480 260' },
    { id: 'db', src: './architecture/modules/db.svg', viewBox: '0 0 200 120' },
  ],
  instances: [
    { id: 'fe', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 480, height: 260 } },
    { id: 'be', module: 'backend', position: { x: 700, y: 0 }, size: { width: 480, height: 260 } },
    { id: 'db', module: 'db', position: { x: 1400, y: 0 }, size: { width: 200, height: 120 } },
  ],
  edges: [
    { id: 'e1', from: { instance: 'fe', port: 'api' }, to: { instance: 'be', port: 'api' } },
    { id: 'e2', from: { instance: 'db', port: 'sql' }, to: { instance: 'be', port: 'store' } },
  ],
}

// 边的端点要指向已声明的端口，所以端口补在模块上（与 MANIFEST 共用一份）。
const withPorts = (manifest) => ({
  ...manifest,
  modules: [
    { ...manifest.modules[0], ports: { api: { x: 480, y: 130 } } },
    { ...manifest.modules[1], ports: { api: { x: 0, y: 130 }, store: { x: 480, y: 130 } } },
    { ...manifest.modules[2], ports: { sql: { x: 0, y: 60 } } },
  ],
})

function graphWith(interactions) {
  const result = parseSceneManifest({ manifest: { ...withPorts(MANIFEST), interactions }, sceneRelativePath: SCENE_PATH })
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  return result.graph
}

test('element-scoped interactions win over instance-scoped fallbacks', () => {
  const graph = graphWith([
    { target: { instance: 'be' }, event: 'click', action: 'highlight-related', payload: {} },
    { target: { instance: 'be', element: 'api-service' }, event: 'click', action: 'open-file', payload: { file: './architecture/details/backend.md' } },
  ])
  const onElement = matchSceneInteractions(graph, { instanceId: 'be', elementId: 'api-service' }, 'click')
  assert.equal(onElement.length, 1)
  assert.equal(onElement[0].interaction.action, 'open-file')

  const onInstance = matchSceneInteractions(graph, { instanceId: 'be', elementId: 'other-card' }, 'click')
  assert.deepEqual(
    onInstance.map((match) => match.interaction.action),
    ['highlight-related'],
  )
  // 实例级交互命中元素时保留元素 id，供动作按元素锚点显示。
  assert.equal(onInstance[0].elementId, 'other-card')
})

test('several interactions on the same target and event all run in declaration order', () => {
  const graph = graphWith([
    { target: { instance: 'fe' }, event: 'hover', action: 'show-tooltip', payload: { text: '前端入口' } },
    { target: { instance: 'fe' }, event: 'hover', action: 'open-inspector', payload: { text: 'React SPA' } },
  ])
  const matches = matchSceneInteractions(graph, { instanceId: 'fe', elementId: null }, 'hover')
  assert.deepEqual(
    matches.map((match) => match.interaction.action),
    ['show-tooltip', 'open-inspector'],
  )
  assert.equal(matchSceneInteractions(graph, { instanceId: 'fe', elementId: null }, 'click').length, 0)
  assert.equal(matchSceneInteractions(graph, { instanceId: 'db', elementId: null }, 'hover').length, 0)
  assert.deepEqual(matchSceneInteractions(graph, null, 'hover'), [])
})

test('the hover key distinguishes elements inside one instance', () => {
  assert.equal(sceneHitKey({ instanceId: 'be', elementId: 'api-service' }), 'be#api-service')
  assert.equal(sceneHitKey({ instanceId: 'be', elementId: null }), 'be')
  assert.equal(sceneHitKey(null), null)
})

test('related instances follow direct edges in both directions', () => {
  const graph = graphWith([])
  assert.deepEqual([...sceneRelatedInstanceIds(graph, 'be')].sort(), ['be', 'db', 'fe'])
  assert.deepEqual([...sceneRelatedInstanceIds(graph, 'fe')], ['fe', 'be'])
  assert.deepEqual([...sceneRelatedInstanceIds(graph, 'db')], ['db', 'be'])
})
