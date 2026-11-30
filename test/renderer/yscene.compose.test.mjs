import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { composeScene, SCENE_PLACEHOLDER_SIZE } = loadTsModule('src/core/renderer/pages/code/scene/scene.compose.ts')
const { parseSceneManifest } = loadTsModule('src/core/renderer/pages/code/scene/scene.parser.ts')

const SCENE_PATH = 'visualizations/architecture.yscene'

const MANIFEST = {
  type: 'workbench-yscene',
  schemaVersion: 1,
  scene: { id: 'architecture', layout: { mode: 'manual' } },
  modules: [
    { id: 'frontend', src: './architecture/modules/frontend.svg', viewBox: '0 0 480 260', title: '前端', ports: { out: { x: 480, y: 130, side: 'right' } } },
    { id: 'backend', src: './architecture/modules/backend.svg', viewBox: '0 0 400 200', ports: { in: { x: 0, y: 100, side: 'left' } } },
  ],
  instances: [
    { id: 'fe', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 480, height: 260 } },
    { id: 'be', module: 'backend', position: { x: 700, y: 30 }, size: { width: 400, height: 200 } },
  ],
  edges: [{ id: 'fe-be', from: { instance: 'fe', port: 'out' }, to: { instance: 'be', port: 'in' }, label: 'gRPC' }],
}

function toGraph(manifest = MANIFEST) {
  const result = parseSceneManifest({ manifest, sceneRelativePath: SCENE_PATH })
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  return result.graph
}

function readyModule(moduleId, overrides = {}) {
  const viewBox = overrides.viewBox ?? null
  const parts = viewBox ? viewBox.split(/[\s,]+/).map(Number) : null
  return {
    status: 'ready',
    asset: {
      moduleId,
      relativePath: `visualizations/architecture/modules/${moduleId}.svg`,
      innerMarkup: '<g></g>',
      elementIds: ['card'],
      viewBox,
      parsedViewBox: parts ? { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3] } : null,
      intrinsicSize: overrides.intrinsicSize ?? null,
      hash: moduleId,
      mtimeMs: 1,
    },
  }
}

const BOTH_READY = new Map([
  ['fe', readyModule('frontend', { viewBox: '0 0 480 260' })],
  ['be', readyModule('backend', { viewBox: '0 0 400 200' })],
])

test('compose maps svg-local ports into scene coordinates and routes the edge between them', () => {
  const composed = composeScene(toGraph(), BOTH_READY)
  assert.deepEqual(
    composed.instances.map((instance) => instance.instanceId),
    ['fe', 'be'],
  )
  assert.equal(composed.instances[0].viewBox, '0 0 480 260')
  assert.equal(composed.instances[0].title, '前端')
  assert.equal(composed.instances[0].drawable, true)
  assert.equal(composed.edges.length, 1)
  // fe.out → 场景 (480,130)，be.in → 场景 (700, 30+100)：同一水平线，共线拐点被化简成直线。
  // 两端各收口 6，箭头不再压在模块边框上。
  assert.equal(composed.edges[0].d, 'M486 130 L694 130')
  assert.deepEqual(composed.edges[0].labelPoint, { x: 590, y: 130 })
  assert.equal(composed.edges[0].label, 'gRPC')
  // 端口圆点仍按未收口的端口坐标绘制，并按「实例 + 端口」去重。
  assert.deepEqual(
    composed.ports.map((port) => [port.key, port.point.x, port.point.y]),
    [
      ['fe:out', 480, 130],
      ['be:in', 700, 130],
    ],
  )
  assert.deepEqual(composed.ports[0].edgeIds, ['fe-be'])
})

test('两条线共用一个端口时锚点圆点只画一次', () => {
  const graph = toGraph({
    ...MANIFEST,
    edges: [
      { id: 'fe-be', from: { instance: 'fe', port: 'out' }, to: { instance: 'be', port: 'in' } },
      { id: 'fe-be-again', from: { instance: 'fe', port: 'out' }, to: { instance: 'be', port: 'in' } },
    ],
  })
  const composed = composeScene(graph, BOTH_READY)
  assert.equal(composed.edges.length, 2)
  // 两条线共用同一对端口：圆点仍是「实例 + 端口」各一枚，不是每条线一枚。
  assert.equal(composed.ports.length, 2)
  assert.deepEqual(composed.ports[0].edgeIds, ['fe-be', 'fe-be-again'])
})

test('同一对端口之间的平行连线，标签沿法线错开不再叠成糊字', () => {
  const graph = toGraph({
    ...MANIFEST,
    edges: [
      { id: 'fe-be-a', from: { instance: 'fe', port: 'out' }, to: { instance: 'be', port: 'in' }, label: 'Canonical Document' },
      { id: 'fe-be-b', from: { instance: 'fe', port: 'out' }, to: { instance: 'be', port: 'in' }, label: 'OTLP' },
    ],
  })
  const composed = composeScene(graph, BOTH_READY)
  assert.deepEqual(
    composed.edges.map((edge) => edge.labelPoint),
    [
      { x: 590, y: 117 },
      { x: 590, y: 143 },
    ],
  )
})

test('the root viewBox is derived from instance bounds plus padding', () => {
  const composed = composeScene(toGraph(), new Map())
  // 实例覆盖 x 0..1100、y 0..260 → 长边 1100 的 6% → 留白 66
  assert.deepEqual(composed.bounds, { x: -66, y: -66, width: 1232, height: 392 })
  assert.equal(composed.viewBox, '-66 -66 1232 392')
})

test('a missing module degrades to an error placeholder without dropping the scene', () => {
  const states = new Map([
    ['fe', { status: 'error', failure: { moduleId: 'frontend', relativePath: 'visualizations/architecture/modules/frontend.svg', reason: 'missing', message: 'ENOENT' } }],
    ['be', readyModule('backend', { viewBox: '0 0 400 200' })],
  ])
  const composed = composeScene(toGraph(), states)
  assert.equal(composed.instances.length, 2)
  assert.equal(composed.instances[0].status, 'error')
  assert.equal(composed.instances[0].failureReason, 'missing')
  assert.equal(composed.instances[0].drawable, false)
  assert.equal(composed.instances[1].status, 'ready')
  assert.equal(composed.edges.length, 0)
  // 线没出图，端口锚点也不该留在画布上。
  assert.equal(composed.ports.length, 0)
})

test('loading instances keep their declared slot so the viewport does not jump', () => {
  const composed = composeScene(
    toGraph(),
    new Map([
      ['fe', { status: 'loading' }],
      ['be', { status: 'loading' }],
    ]),
  )
  assert.deepEqual(
    composed.instances.map((instance) => instance.status),
    ['loading', 'loading'],
  )
  assert.deepEqual(composed.instances[0].size, { width: 480, height: 260 })
  assert.equal(composed.edges.length, 0)
  assert.deepEqual(composed.bounds, composeScene(toGraph(), BOTH_READY).bounds)
})

test('an unmeasurable instance falls back to the placeholder box and warns', () => {
  const manifest = {
    ...MANIFEST,
    modules: [{ id: 'bare', src: './architecture/modules/bare.svg' }],
    instances: [{ id: 'bare-1', module: 'bare', position: { x: 10, y: 10 } }],
    edges: [],
  }
  const states = new Map([['bare-1', readyModule('bare')]])
  const composed = composeScene(toGraph(manifest), states)
  assert.deepEqual(composed.instances[0].size, SCENE_PLACEHOLDER_SIZE)
  assert.equal(composed.instances[0].viewBox, null)
  assert.ok(composed.diagnostics.some((diagnostic) => diagnostic.code === 'instance.size.placeholder'))
})

test('an instance without a declared size follows the loaded svg intrinsic size', () => {
  const manifest = {
    ...MANIFEST,
    modules: [{ id: 'fluid', src: './architecture/modules/fluid.svg' }, MANIFEST.modules[1]],
    instances: [{ id: 'fe', module: 'fluid', position: { x: 0, y: 0 } }, MANIFEST.instances[1]],
    edges: [],
  }
  const states = new Map([
    ['fe', readyModule('fluid', { intrinsicSize: { width: 320, height: 180 } })],
    ['be', readyModule('backend', { viewBox: '0 0 400 200' })],
  ])
  const composed = composeScene(toGraph(manifest), states)
  assert.deepEqual(composed.instances[0].size, { width: 320, height: 180 })
  assert.equal(composed.instances[0].viewBox, '0 0 320 180')
})

test('instances render in z order', () => {
  const manifest = {
    ...MANIFEST,
    instances: [
      { id: 'fe', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 480, height: 260 }, z: 2 },
      { id: 'be', module: 'backend', position: { x: 700, y: 30 }, size: { width: 400, height: 200 }, z: 1 },
    ],
  }
  const composed = composeScene(toGraph(manifest), BOTH_READY)
  assert.deepEqual(
    composed.instances.map((instance) => instance.instanceId),
    ['be', 'fe'],
  )
})
