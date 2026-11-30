import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { parseSceneManifest, collectSceneResources } = loadTsModule('src/core/domain/yscene/parser.ts')
const { buildEdgePoints, computeSceneBounds, edgeLabelAnchor, inferPortSide, localToScenePoint, parseViewBox, pointsToPath, simplifyPoints, spreadEdgeLabels, trimEdgeEnds } = loadTsModule('src/core/domain/yscene/geometry.ts')

const SCENE_PATH = 'visualizations/architecture.yscene'

function baseManifest(overrides = {}) {
  return {
    type: 'workbench-yscene',
    schemaVersion: 1,
    scene: { id: 'architecture', title: '系统架构图', layout: { mode: 'manual' } },
    modules: [
      { id: 'frontend', src: './architecture/modules/frontend.svg', viewBox: '0 0 480 260', ports: { api: { x: 480, y: 130, side: 'right' } } },
      { id: 'backend', src: './architecture/modules/backend.svg', viewBox: '0 0 480 260', ports: { api: { x: 0, y: 130, side: 'left' }, database: { x: 480, y: 130, side: 'right' } } },
    ],
    instances: [
      { id: 'frontend-main', module: 'frontend', position: { x: 100, y: 200 }, size: { width: 480, height: 260 } },
      { id: 'backend-main', module: 'backend', position: { x: 800, y: 200 }, size: { width: 480, height: 260 } },
    ],
    edges: [{ id: 'frontend-api', from: { instance: 'frontend-main', port: 'api' }, to: { instance: 'backend-main', port: 'api' }, label: 'HTTP', routing: 'orthogonal' }],
    interactions: [{ target: { instance: 'backend-main', element: 'api-service' }, event: 'click', action: 'open-inspector', payload: { document: './architecture/details/backend.md' } }],
    ...overrides,
  }
}

function parse(overrides = {}, sceneRelativePath = SCENE_PATH) {
  return parseSceneManifest({ manifest: baseManifest(overrides), sceneRelativePath })
}

test('parses a v1 manifest into a scene graph with resolved ports and bounds', () => {
  const result = parse()
  assert.equal(result.ok, true)
  assert.equal(result.graph.modules.length, 2)
  assert.deepEqual(result.graph.modules[0].src, 'visualizations/architecture/modules/frontend.svg')
  assert.deepEqual(result.graph.modules[0].ports.api, { x: 480, y: 130, side: 'right' })
  assert.deepEqual(result.graph.instances[1].size, { width: 480, height: 260 })
  assert.deepEqual(result.graph.edges[0].to, { kind: 'port', instanceId: 'backend-main', portId: 'api' })
  assert.deepEqual(result.graph.interactions[0].target, { instanceId: 'backend-main', elementId: 'api-service' })
  // 交互引用的文档同样折算成项目相对路径，Viewer 拿到的就是可直接打开的路径
  assert.equal(result.graph.interactions[0].payload.document, 'visualizations/architecture/details/backend.md')
  // bounds: instances span x 100..1280, y 200..460 → 6% of 1180 ≈ 71 padding
  assert.equal(result.graph.bounds.x, 100 - 71)
  assert.equal(result.graph.bounds.width, 1180 + 142)
})

test('instance size falls back to the module viewBox', () => {
  const result = parse({
    instances: [{ id: 'frontend-main', module: 'frontend', position: { x: 0, y: 0 } }],
    edges: [],
    interactions: [],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.graph.instances[0].size, { width: 480, height: 260 })
  assert.equal(result.graph.instances[0].sizeDerived, false)
})

test('unknown fields are rejected instead of silently ignored', () => {
  const manifest = baseManifest()
  manifest.instances[0].positions = { x: 1, y: 1 }
  const result = parseSceneManifest({ manifest, sceneRelativePath: SCENE_PATH })
  assert.equal(result.ok, false)
  assert.ok(result.diagnostics.some((entry) => entry.code === 'schema.unknown-field'))
})

test('a typo in position is reported with the field path', () => {
  const manifest = baseManifest()
  manifest.instances[0].position = { x: '100', y: 200 }
  const result = parseSceneManifest({ manifest, sceneRelativePath: SCENE_PATH })
  assert.equal(result.ok, false)
  assert.equal(result.diagnostics[0].path, 'instances[0].position.x')
})

test('a non-object manifest is rejected by the schema', () => {
  const result = parseSceneManifest({ manifest: '{"type":', sceneRelativePath: SCENE_PATH })
  assert.equal(result.ok, false)
  assert.ok(result.diagnostics.some((entry) => entry.code.startsWith('schema.')))
})

test('unsupported schema version is called out separately', () => {
  const result = parse({ schemaVersion: 2 })
  assert.equal(result.ok, false)
  assert.equal(result.diagnostics[0].code, 'schema.version-unsupported')
})

test('semantic errors reference cross-object relations', () => {
  const missingModule = parse({
    instances: [{ id: 'frontend-main', module: 'nope', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } }],
    edges: [],
  })
  assert.equal(missingModule.ok, false)
  assert.ok(missingModule.diagnostics.some((entry) => entry.code === 'instance.module.missing'))

  const missingEdgeInstance = parse({ instances: [{ id: 'frontend-main', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } }] })
  assert.ok(missingEdgeInstance.diagnostics.some((entry) => entry.code === 'edge.to.instance.missing'))

  const missingInteractionInstance = parse({ interactions: [{ target: { instance: 'ghost' }, event: 'click', action: 'highlight-related', payload: {} }], edges: [] })
  assert.ok(missingInteractionInstance.diagnostics.some((entry) => entry.code === 'interaction.instance.missing'))
})

test('duplicate ids are reported per namespace', () => {
  const result = parse({
    instances: [
      { id: 'frontend-main', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } },
      { id: 'frontend-main', module: 'backend', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } },
    ],

    edges: [],
  })
  assert.equal(result.ok, false)
  assert.ok(result.diagnostics.some((entry) => entry.code === 'instance.id.duplicate'))

  const duplicatedModule = parse({
    modules: [
      { id: 'frontend', src: './a.svg', viewBox: '0 0 10 10' },
      { id: 'frontend', src: './b.svg', viewBox: '0 0 10 10' },
    ],
  })
  assert.ok(duplicatedModule.diagnostics.some((entry) => entry.code === 'module.id.duplicate'))
})

test('edges must point at declared ports', () => {
  const result = parse({ edges: [{ id: 'bad', from: { instance: 'frontend-main', port: 'ghost' }, to: { instance: 'backend-main', port: 'api' } }] })
  assert.equal(result.ok, false)
  assert.ok(result.diagnostics.some((entry) => entry.code === 'edge.from.port.missing'))
})

test('groups validate membership: unknown member or duplicated group id blocks rendering, overlap only warns', () => {
  const result = parse({ groups: [{ id: 'core', title: '核心', instances: ['frontend-main', 'backend-main'] }] })
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.graph.groups.map((group) => [group.id, group.title, group.instanceIds.length]),
    [['core', '核心', 2]],
  )

  const missingMember = parse({ groups: [{ id: 'core', instances: ['ghost'] }], edges: [], interactions: [] })
  assert.equal(missingMember.ok, false)
  assert.ok(missingMember.diagnostics.some((entry) => entry.code === 'group.instance.missing'))

  const duplicatedId = parse({
    groups: [
      { id: 'core', instances: ['frontend-main'] },
      { id: 'core', instances: ['backend-main'] },
    ],
    edges: [],
    interactions: [],
  })
  assert.ok(duplicatedId.diagnostics.some((entry) => entry.code === 'group.id.duplicate'))

  // 同一实例被两个组圈住只会让两块带子重叠，不是写错，所以留 warning。
  const overlap = parse({
    groups: [
      { id: 'a', instances: ['frontend-main'] },
      { id: 'b', instances: ['frontend-main', 'backend-main'] },
    ],
    edges: [],
    interactions: [],
  })
  assert.equal(overlap.ok, true)
  assert.ok(overlap.diagnostics.some((entry) => entry.code === 'group.instance.overlap' && entry.level === 'warning'))

  const typo = parse({ groups: [{ id: 'core', member: ['frontend-main'] }], edges: [], interactions: [] })
  assert.equal(typo.ok, false)
  assert.ok(typo.diagnostics.some((entry) => entry.code === 'schema.unknown-field'))
})

test('absolute module paths are rejected, sibling paths only warn', () => {
  const absolute = parse({ modules: [{ id: 'frontend', src: '/etc/passwd.svg' }], instances: [{ id: 'frontend-main', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } }], edges: [], interactions: [] })
  assert.ok(absolute.diagnostics.some((entry) => entry.code === 'module.src.absolute'))

  const sibling = parse({ modules: [{ id: 'frontend', src: '../shared/logo.svg', viewBox: '0 0 10 10' }], instances: [{ id: 'frontend-main', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } }], edges: [], interactions: [] })
  assert.equal(sibling.ok, true)
  assert.ok(sibling.diagnostics.some((entry) => entry.code === 'module.src.outside-scene-dir'))
  assert.equal(sibling.graph.modules[0].src, 'shared/logo.svg')

  const escaping = parse({ modules: [{ id: 'frontend', src: '../../../etc/passwd.svg' }], instances: [{ id: 'frontend-main', module: 'frontend', position: { x: 0, y: 0 }, size: { width: 10, height: 10 } }], edges: [], interactions: [] })
  assert.ok(escaping.diagnostics.some((entry) => entry.code === 'module.src.outside-project'))
})

test('interaction payloads are bound to their action', () => {
  const missingDocument = parse({ interactions: [{ target: { instance: 'backend-main' }, event: 'click', action: 'open-inspector', payload: {} }] })
  assert.equal(missingDocument.ok, false)

  const navigate = parse({ interactions: [{ target: { instance: 'backend-main' }, event: 'click', action: 'navigate-to', payload: { scene: './sequence.yscene' } }] })
  assert.equal(navigate.ok, true)
  assert.equal(
    collectSceneResources(navigate.graph, SCENE_PATH).some((resource) => resource.kind === 'scene-target' && resource.path === 'visualizations/sequence.yscene'),
    true,
  )
})

test('端点写成 scene 时按声明文件折算路径，并计入场景依赖', () => {
  const result = parse({ edges: [{ id: 'to-seq', from: { instance: 'frontend-main', port: 'api' }, to: { scene: './sequence.yscene' }, label: '明细' }] })
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  assert.deepEqual(result.graph.edges[0].to, { kind: 'scene', scenePath: 'visualizations/sequence.yscene', title: null })
  assert.equal(result.graph.edges[0].from.kind, 'port')
  // 出口桩和 navigate-to 同属「目标场景」：CLI 的资源存在性检查靠这一条。
  assert.equal(
    collectSceneResources(result.graph, SCENE_PATH).some((resource) => resource.kind === 'scene-target' && resource.path === 'visualizations/sequence.yscene'),
    true,
  )
})

test('出口桩只判路径与场景归属，不读第二个文件', () => {
  const escaping = parse({ edges: [{ id: 'e', from: { instance: 'frontend-main', port: 'api' }, to: { scene: '../../../etc/x.yscene' } }] })
  assert.equal(escaping.ok, false)
  assert.ok(escaping.diagnostics.some((entry) => entry.code === 'edge.to.scene.invalid'))

  const notScene = parse({ edges: [{ id: 'e', from: { instance: 'frontend-main', port: 'api' }, to: { scene: './notes.md' } }] })
  assert.equal(notScene.ok, true, JSON.stringify(notScene.diagnostics))
  assert.ok(notScene.diagnostics.some((entry) => entry.code === 'edge.to.scene.not-yscene' && entry.level === 'warning'))

  // 两端都是桩等于这条线在本场景上没有任何落点
  const dangling = parse({ edges: [{ id: 'e', from: { scene: './a.yscene' }, to: { scene: './b.yscene' } }] })
  assert.equal(dangling.ok, false)
  assert.ok(dangling.diagnostics.some((entry) => entry.code === 'edge.scene.anchor.missing'))
})

test('端点混写 instance 与 scene 由 schema 挡下', () => {
  const mixed = parse({ edges: [{ id: 'e', from: { instance: 'frontend-main', port: 'api', scene: './x.yscene' }, to: { instance: 'backend-main', port: 'api' } }] })
  assert.equal(mixed.ok, false)
  assert.ok(mixed.diagnostics.some((entry) => entry.code.startsWith('schema.')))
})

test('viewBox parsing accepts commas and rejects degenerate boxes', () => {
  assert.deepEqual(parseViewBox('0 0 480 260'), { minX: 0, minY: 0, width: 480, height: 260 })
  assert.deepEqual(parseViewBox('10, 20, 480,260'), { minX: 10, minY: 20, width: 480, height: 260 })
  assert.equal(parseViewBox('0 0 0 260'), null)
  assert.equal(parseViewBox('nope'), null)
})

test('port side is inferred from the port position when omitted', () => {
  const viewBox = { minX: 0, minY: 0, width: 480, height: 260 }
  assert.equal(inferPortSide(viewBox, { x: 480, y: 130 }), 'right')
  assert.equal(inferPortSide(viewBox, { x: 0, y: 130 }), 'left')
  assert.equal(inferPortSide(viewBox, { x: 240, y: 0 }), 'top')
  assert.equal(inferPortSide(viewBox, { x: 240, y: 260 }), 'bottom')
})

test('local port coordinates map into scene coordinates through the instance box', () => {
  const viewBox = { minX: 0, minY: 0, width: 480, height: 260 }
  const instance = { id: 'backend-main', moduleId: 'backend', position: { x: 800, y: 200 }, size: { width: 960, height: 520 }, sizeDerived: false, z: 0 }
  assert.deepEqual(localToScenePoint(viewBox, instance, { x: 480, y: 130 }), { x: 1760, y: 460 })
})

test('orthogonal routing leaves both ports perpendicular and stays axis-aligned', () => {
  const points = buildEdgePoints({ x: 580, y: 330 }, 'right', { x: 800, y: 330 }, 'left', 'orthogonal')
  assert.deepEqual(points[0], { x: 580, y: 330 })
  assert.deepEqual(points[points.length - 1], { x: 800, y: 330 })
  for (let index = 0; index < points.length - 1; index += 1) {
    const a = points[index]
    const b = points[index + 1]
    assert.ok(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, `segment ${index} is not axis aligned`)
  }
  // 同一水平线上的左右端口应被折叠成一条直线
  assert.equal(points.length, 2)
})

test('orthogonal routing skips the exit stub when the peer sits behind the port', () => {
  // 下方端口连向上方目标：桩会折回模块自身，此时应贴边直接走折线
  const points = buildEdgePoints({ x: 340, y: 460 }, 'bottom', { x: 800, y: 330 }, 'left', 'orthogonal')
  assert.deepEqual(points, [
    { x: 340, y: 460 },
    { x: 340, y: 330 },
    { x: 800, y: 330 },
  ])
})

test('orthogonal routing keeps a stub when the peer is in front of the port', () => {
  const points = buildEdgePoints({ x: 340, y: 460 }, 'bottom', { x: 800, y: 700 }, 'top', 'orthogonal')
  // 桩让折线拐点是 y=580（484 与 676 的中线），共线段被折叠掉
  assert.deepEqual(points, [
    { x: 340, y: 460 },
    { x: 340, y: 580 },
    { x: 800, y: 580 },
    { x: 800, y: 700 },
  ])
})

test('straight routing keeps both endpoints', () => {
  const points = buildEdgePoints({ x: 0, y: 0 }, 'right', { x: 10, y: 5 }, 'left', 'straight')
  assert.deepEqual(points, [
    { x: 0, y: 0 },
    { x: 10, y: 5 },
  ])
})

test('redundant points are simplified away', () => {
  assert.deepEqual(
    simplifyPoints([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
    ]),
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 4 },
    ],
  )
})

test('edge labels anchor on the longest straight segment', () => {
  // 总长中点常落在拐点或短桩上，胶囊底衬会压住折角；最长段中点才放得稳。
  const vertical = edgeLabelAnchor([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 30 },
  ])
  assert.deepEqual(vertical, { point: { x: 10, y: 15 }, axis: { x: 0, y: 1 }, normal: { x: -1, y: 0 } })
  const horizontal = edgeLabelAnchor([
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 6 },
  ])
  assert.deepEqual(horizontal, { point: { x: 20, y: 0 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: 1 } })
  assert.equal(edgeLabelAnchor([{ x: 0, y: 0 }]), null)
})

test('labels sharing one segment are spread along its normal', () => {
  const anchor = { point: { x: 590, y: 130 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: 1 } }
  const stacked = spreadEdgeLabels([anchor, anchor])
  // 两枚胶囊以线为对称轴各让 13，中间留出一条缝让线本身露出来。
  assert.deepEqual(stacked, [
    { x: 590, y: 117 },
    { x: 590, y: 143 },
  ])
  // 单枚标签不动，无标签的线原样透传
  assert.deepEqual(spreadEdgeLabels([anchor]), [{ x: 590, y: 130 }])
  assert.equal(spreadEdgeLabels([null])[0], null)
})

test('labels far apart on the same line keep their own anchors', () => {
  const step = { point: { x: 100, y: 130 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: 1 } }
  const far = { point: { x: 900, y: 130 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: 1 } }
  assert.deepEqual(spreadEdgeLabels([step, far]), [
    { x: 100, y: 130 },
    { x: 900, y: 130 },
  ])
})

test('the label axis is normalized so line direction does not change stacking', () => {
  assert.deepEqual(
    edgeLabelAnchor([
      { x: 130, y: 100 },
      { x: 40, y: 100 },
    ]),
    { point: { x: 85, y: 100 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: 1 } },
  )
})

test('line ends are pulled inward so the arrowhead clears the port', () => {
  assert.deepEqual(
    trimEdgeEnds(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      6,
    ),
    [
      { x: 6, y: 0 },
      { x: 94, y: 0 },
    ],
  )
  // 段比收口还短，两端各自退到中点，不会互相越过
  assert.deepEqual(
    trimEdgeEnds(
      [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
      ],
      6,
    ),
    [
      { x: 2, y: 0 },
      { x: 2, y: 0 },
    ],
  )
})

test('path output stays compact and deterministic', () => {
  assert.equal(
    pointsToPath([
      { x: 0, y: 0 },
      { x: 1.23456, y: 2 },
    ]),
    'M0 0 L1.23 2',
  )
  // 两点线没有拐点，给多大半径都不改变输出
  assert.equal(
    pointsToPath(
      [
        { x: 0, y: 0 },
        { x: 1.23456, y: 2 },
      ],
      10,
    ),
    'M0 0 L1.23 2',
  )
})

test('orthogonal corners get a rounded transition', () => {
  assert.equal(
    pointsToPath(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 80 },
      ],
      10,
    ),
    'M0 0 L90 0 Q100 0 100 10 L100 80',
  )
})

test('the corner radius shrinks to fit short segments', () => {
  assert.equal(
    pointsToPath(
      [
        { x: 0, y: 0 },
        { x: 8, y: 0 },
        { x: 8, y: 8 },
      ],
      10,
    ),
    'M0 0 L4 0 Q8 0 8 4 L8 8',
  )
})

test('scene bounds hug the instances and grow with content', () => {
  const bounds = computeSceneBounds([{ id: 'a', moduleId: 'm', position: { x: 100, y: 200 }, size: { width: 480, height: 260 }, sizeDerived: false, z: 0 }])
  assert.equal(bounds.x <= 100, true)
  assert.equal(bounds.width >= 480, true)
})
