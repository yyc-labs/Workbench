import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildSceneLayoutInput, groupNodeId, readSceneLayoutPositions, withScenePositions, SCENE_AUTO_LAYOUT_DEFAULTS } = loadTsModule('src/core/domain/yscene/layout.ts')
const { parseSceneManifest } = loadTsModule('src/core/domain/yscene/parser.ts')

const SCENE_PATH = 'visualizations/architecture.yscene'

function baseManifest(overrides = {}) {
  return {
    type: 'workbench-yscene',
    schemaVersion: 1,
    scene: { id: 'architecture', title: '系统架构图', layout: { mode: 'auto' } },
    modules: [
      { id: 'frontend', src: './architecture/modules/frontend.svg', viewBox: '0 0 480 260', ports: { api: { x: 480, y: 130, side: 'right' } } },
      { id: 'backend', src: './architecture/modules/backend.svg', viewBox: '0 0 480 260', ports: { api: { x: 0, y: 130, side: 'left' } } },
    ],
    instances: [
      { id: 'frontend-main', module: 'frontend', position: { x: 100, y: 200 }, size: { width: 480, height: 260 } },
      { id: 'backend-main', module: 'backend', position: { x: 800, y: 200 }, size: { width: 480, height: 260 } },
    ],
    edges: [{ id: 'frontend-api', from: { instance: 'frontend-main', port: 'api' }, to: { instance: 'backend-main', port: 'api' }, label: 'HTTP' }],
    ...overrides,
  }
}

function parse(overrides = {}) {
  return parseSceneManifest({ manifest: baseManifest(overrides), sceneRelativePath: SCENE_PATH })
}

test('auto layout is normalized on the graph while manual carries none', () => {
  assert.deepEqual(parse().graph.autoLayout, SCENE_AUTO_LAYOUT_DEFAULTS)
  assert.deepEqual(parse({ scene: { id: 'architecture', layout: { mode: 'auto', direction: 'down', nodeNodeSpacing: 80 } } }).graph.autoLayout, { direction: 'down', nodeNodeSpacing: 80 })
  assert.equal(parse({ scene: { id: 'architecture', layout: { mode: 'manual' } } }).graph.autoLayout, null)
})

test('an unknown layout mode is rejected by the schema', () => {
  const result = parse({ scene: { id: 'architecture', layout: { mode: 'elk' } } })
  assert.equal(result.ok, false)
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code.startsWith('schema.')))
})

test('the layout input carries node sizes and only in-scene relations', () => {
  const graph = parse().graph
  const sizes = new Map([
    ['frontend-main', { width: 480, height: 260 }],
    ['backend-main', { width: 400.6, height: 260 }],
  ])
  const input = buildSceneLayoutInput(graph, sizes)
  assert.equal(input.layoutOptions['elk.algorithm'], 'layered')
  assert.equal(input.layoutOptions['elk.direction'], 'RIGHT')
  assert.equal(input.layoutOptions['elk.edgeRouting'], 'NONE')
  assert.equal(input.layoutOptions['elk.spacing.nodeNode'], '120')
  assert.deepEqual(input.children, [
    { id: 'frontend-main', width: 480, height: 260 },
    { id: 'backend-main', width: 401, height: 260 },
  ])
  assert.deepEqual(input.edges, [{ id: 'frontend-api', sources: ['frontend-main'], targets: ['backend-main'] }])
})

test('down direction and missing sizes fall back without breaking the input', () => {
  const graph = parse({ scene: { id: 'architecture', layout: { mode: 'auto', direction: 'down' } } }).graph
  const input = buildSceneLayoutInput(graph, new Map([['frontend-main', { width: 0, height: 120 }]]))
  assert.equal(input.layoutOptions['elk.direction'], 'DOWN')
  const placeholder = input.children.find((child) => child.id === 'frontend-main')
  assert.ok(placeholder.width > 0 && placeholder.height > 0)
  assert.notDeepEqual(placeholder, { width: 0, height: 120 })
  // 尺寸缺失不影响拓扑：连线照旧参与分层，只是这一格按占位盒排。
  assert.deepEqual(input.edges, [{ id: 'frontend-api', sources: ['frontend-main'], targets: ['backend-main'] }])
})

test('cross-scene stubs and self references are dropped from the layout graph', () => {
  const graph = parse({
    edges: [
      { id: 'loop', from: { instance: 'frontend-main', port: 'api' }, to: { instance: 'frontend-main', port: 'api' } },
      { id: 'stub', from: { instance: 'backend-main', port: 'api' }, to: { scene: './sequence.yscene', title: '时序' } },
    ],
  }).graph
  assert.deepEqual(buildSceneLayoutInput(graph, new Map()).edges, [])
})

test('groups become ELK containers and ungrouped instances stay on the top level', () => {
  const graph = parse({ groups: [{ id: 'control', instances: ['frontend-main'] }] }).graph
  const sizes = new Map([
    ['frontend-main', { width: 480, height: 260 }],
    ['backend-main', { width: 480, height: 260 }],
  ])
  const input = buildSceneLayoutInput(graph, sizes)
  assert.equal(input.layoutOptions['elk.hierarchyHandling'], 'INCLUDE_CHILDREN')
  assert.deepEqual(input.children, [
    { id: groupNodeId('control'), layoutOptions: { 'elk.padding': '[top=44,left=28,bottom=28,right=28]' }, children: [{ id: 'frontend-main', width: 480, height: 260 }] },
    { id: 'backend-main', width: 480, height: 260 },
  ])
  // 连线照旧按实例 id 引用，跨容器的关系由 ELK 自己找得到。
  assert.deepEqual(input.edges, [{ id: 'frontend-api', sources: ['frontend-main'], targets: ['backend-main'] }])
})

test('a scene without groups stays a flat layout graph', () => {
  const input = buildSceneLayoutInput(parse().graph, new Map())
  assert.equal(input.layoutOptions['elk.hierarchyHandling'], undefined)
  assert.equal(
    input.children.every((child) => child.children === undefined),
    true,
  )
})

test('an instance claimed by two groups only enters the first container', () => {
  const graph = parse({
    groups: [
      { id: 'a', instances: ['frontend-main', 'backend-main'] },
      { id: 'b', instances: ['frontend-main'] },
    ],
  }).graph
  const input = buildSceneLayoutInput(graph, new Map())
  // 空容器不进图，否则 ELK 会因为「分组里没有节点」报错。
  assert.deepEqual(
    input.children.map((child) => child.id),
    [groupNodeId('a')],
  )
  assert.deepEqual(
    input.children[0].children.map((child) => child.id),
    ['frontend-main', 'backend-main'],
  )
})

test('nested results are flattened with the container offset added', () => {
  const positions = readSceneLayoutPositions({
    children: [
      { id: groupNodeId('control'), x: 40, y: 20, children: [{ id: 'frontend-main', x: 28, y: 44 }] },
      { id: 'backend-main', x: 700, y: 20 },
    ],
  })
  assert.deepEqual(positions.get('frontend-main'), { x: 68, y: 64 })
  assert.deepEqual(positions.get('backend-main'), { x: 700, y: 20 })
})

test('layout results are read defensively', () => {
  const positions = readSceneLayoutPositions({
    children: [{ id: 'a', x: 12, y: 30 }, { id: 'b', x: Number.NaN, y: 4 }, { id: 'c' }, { x: 1, y: 2 }],
  })
  assert.deepEqual(Array.from(positions), [['a', { x: 12, y: 30 }]])
})

test('positions are applied as a new graph and never mutate the source', () => {
  const graph = parse().graph
  const untouched = withScenePositions(graph, new Map())
  assert.equal(untouched, graph)
  const moved = withScenePositions(
    graph,
    new Map([
      ['backend-main', { x: 0, y: 0 }],
      ['frontend-main', graph.instances[0].position],
    ]),
  )
  assert.notEqual(moved, graph)
  assert.deepEqual(moved.instances[1].position, { x: 0, y: 0 })
  assert.deepEqual(graph.instances[1].position, { x: 800, y: 200 })
  assert.deepEqual(moved.edges, graph.edges)
})
