import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { expandSceneIncludes, lookupSceneOrigin, sceneOriginBaseDir } = loadTsModule('src/core/domain/yscene/imports.ts')
const { parseJsonc } = loadTsModule('src/core/domain/yscene/jsonc.ts')
const { collectSceneResources, createSceneSourceResolver, parseSceneManifest } = loadTsModule('src/core/domain/yscene/parser.ts')

const ENTRY = 'docs/scene/architecture.yscene'

function reader(files) {
  return async (relativePath) => {
    if (!(relativePath in files)) throw new Error(`ENOENT: no such file, open '${relativePath}'`)
    return files[relativePath]
  }
}

function expand(files, source = files[ENTRY]) {
  return expandSceneIncludes({ source, sceneRelativePath: ENTRY, readFile: reader(files) })
}

function json(value) {
  return JSON.stringify(value)
}

test('JSONC 允许行注释、块注释与尾随逗号，注释里的引号不干扰扫描', () => {
  const result = parseJsonc(`{
    // 入口清单说明
    "id": "a//b",           /* 块注释
       跨行 */
    "list": [1, 2, 3,],
    "url": "http://x/y",
  }`)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, { id: 'a//b', list: [1, 2, 3], url: 'http://x/y' })
})

test('JSONC 语法错误保留原始消息', () => {
  const result = parseJsonc('{"a": ')
  assert.equal(result.ok, false)
  assert.ok(result.message.length > 0)
})

test('$include 把片段数组就地拼接，并记录展开后的指针与来源', async () => {
  const expanded = await expand({
    [ENTRY]: json({
      modules: [{ $include: './parts/frontend.modules.json' }, { id: 'redis', src: './modules/redis.svg' }],
      instances: [{ $include: './parts/frontend.instances.json' }, { id: 'redis-main', module: 'redis', position: { x: 0, y: 0 } }],
    }),
    'docs/scene/parts/frontend.modules.json': json([{ id: 'frontend', src: './modules/frontend.svg' }]),
    'docs/scene/parts/frontend.instances.json': json([
      { id: 'frontend-main', module: 'frontend', position: { x: 100, y: 200 } },
      { id: 'frontend-mobile', module: 'frontend', position: { x: 100, y: 600 } },
    ]),
  })

  assert.deepEqual(expanded.diagnostics, [])
  assert.deepEqual(
    expanded.manifest.modules.map((module) => module.id),
    ['frontend', 'redis'],
  )
  assert.deepEqual(
    expanded.manifest.instances.map((instance) => instance.id),
    ['frontend-main', 'frontend-mobile', 'redis-main'],
  )
  // 入口里写了两条，展开后 instances 有 3 条；来源必须指回片段自己的下标。
  assert.deepEqual(expanded.origins.get('/instances/1'), { filePath: 'docs/scene/parts/frontend.instances.json', baseDir: 'docs/scene/parts', sourcePointer: '/instances/1', itemIndex: 1 })
  assert.equal(expanded.origins.get('/instances/2').filePath, ENTRY)
  assert.equal(expanded.origins.get('/instances/2').sourcePointer, '/instances/1')
  assert.deepEqual(expanded.dependencies, [ENTRY, 'docs/scene/parts/frontend.modules.json', 'docs/scene/parts/frontend.instances.json'])
})

test('groups 同样是合法的 $include 位置，来源指回片段自己', async () => {
  const expanded = await expand({
    [ENTRY]: json({
      groups: [{ id: 'inline', instances: ['redis-main'] }, { $include: './parts/groups.json' }],
    }),
    'docs/scene/parts/groups.json': json([{ id: 'core', title: '核心', instances: ['frontend-main'] }]),
  })
  assert.deepEqual(expanded.diagnostics, [])
  assert.deepEqual(
    expanded.manifest.groups.map((group) => group.id),
    ['inline', 'core'],
  )
  assert.equal(expanded.origins.get('/groups/1').filePath, 'docs/scene/parts/groups.json')
})

test('嵌套 include 继续展开，相对路径以各自片段目录为基准', async () => {
  const expanded = await expand({
    [ENTRY]: json({ edges: [{ $include: './parts/edges.json' }] }),
    'docs/scene/parts/edges.json': json([{ $include: './nested/frontend.edges.json' }, { id: 'e2', from: { instance: 'b', port: 'p' }, to: { instance: 'c', port: 'q' } }]),
    'docs/scene/parts/nested/frontend.edges.json': json([{ id: 'e1', from: { instance: 'a', port: 'p' }, to: { instance: 'b', port: 'q' } }]),
  })

  assert.deepEqual(expanded.diagnostics, [])
  assert.deepEqual(
    expanded.manifest.edges.map((edge) => edge.id),
    ['e1', 'e2'],
  )
  assert.equal(expanded.origins.get('/edges/0').filePath, 'docs/scene/parts/nested/frontend.edges.json')
  assert.equal(sceneOriginBaseDir(expanded.origins, '/edges/0', ENTRY), 'docs/scene/parts/nested')
  assert.equal(sceneOriginBaseDir(expanded.origins, '/edges/1', ENTRY), 'docs/scene/parts')
  // 非片段位置的深层指针要能回溯到所属声明
  assert.equal(lookupSceneOrigin(expanded.origins, '/edges/0/from/instance').filePath, 'docs/scene/parts/nested/frontend.edges.json')
})

test('同一片段在不同位置各引一次不算循环，重复交给语义层', async () => {
  const expanded = await expand({
    [ENTRY]: json({ modules: [{ $include: './parts/shared.json' }, { $include: './parts/shared.json' }] }),
    'docs/scene/parts/shared.json': json([{ id: 'frontend', src: './modules/frontend.svg' }]),
  })
  assert.deepEqual(expanded.diagnostics, [])
  assert.equal(expanded.manifest.modules.length, 2)
})

test('片段根节点不是数组 / 读不到 / 语法坏，分别给出可定位的诊断', async () => {
  const notArray = await expand({ [ENTRY]: json({ modules: [{ $include: './parts/obj.json' }] }), 'docs/scene/parts/obj.json': json({ id: 'frontend' }) })
  assert.equal(notArray.diagnostics[0].code, 'scene.include.expected-array')
  assert.equal(notArray.diagnostics[0].file, ENTRY)

  const missing = await expand({ [ENTRY]: json({ instances: [{ $include: './parts/ghost.json' }] }) })
  assert.equal(missing.diagnostics[0].code, 'scene.include.missing')
  assert.match(missing.diagnostics[0].message, /parts\/ghost\.json/)

  const broken = await expand({ [ENTRY]: json({ edges: [{ $include: './parts/broken.json' }] }), 'docs/scene/parts/broken.json': '[{"id": ' })
  assert.equal(broken.diagnostics[0].code, 'scene.include.invalid-json')
  // 坏掉的片段仍然计入依赖，用户补回内容时才需要重解析
  assert.equal(broken.dependencies.includes('docs/scene/parts/broken.json'), true)
})

test('$include 必须单独成对象，且只接受项目内路径字符串', async () => {
  const mixed = await expand({
    [ENTRY]: json({ modules: [{ $include: './parts/a.json', id: 'frontend' }] }),
    'docs/scene/parts/a.json': json([]),
  })
  assert.equal(mixed.diagnostics[0].code, 'scene.include.mixed-keys')

  const nonString = await expand({ [ENTRY]: json({ modules: [{ $include: 42 }] }) })
  assert.equal(nonString.diagnostics[0].code, 'scene.include.invalid-path')

  const escaping = await expand({ [ENTRY]: json({ modules: [{ $include: '../../../../../etc/passwd.json' }] }) })
  assert.equal(escaping.diagnostics[0].code, 'scene.include.invalid-path')
  assert.match(escaping.diagnostics[0].message, /escapes the project root/)

  const absolute = await expand({ [ENTRY]: json({ modules: [{ $include: '/etc/passwd.json' }] }) })
  assert.match(absolute.diagnostics[0].message, /must be a project-relative path/)
})

test('$include 只允许出现在四个集合的元素位置', async () => {
  const expanded = await expand({
    [ENTRY]: json({
      scene: { id: 'x', $include: './parts/title.json' },
      instances: [{ id: 'frontend-main', module: 'frontend', position: { $include: './parts/position.json' } }],
    }),
  })
  const codes = expanded.diagnostics.filter((diagnostic) => diagnostic.code === 'scene.include.invalid-position')
  assert.equal(codes.length, 2)
  assert.deepEqual(
    codes.map((diagnostic) => diagnostic.path),
    ['/scene', '/instances/0/position'],
  )
})

test('循环引用按调用栈判定，深度超过 8 层停止', async () => {
  const cyclic = await expand({
    [ENTRY]: json({ modules: [{ $include: './parts/a.json' }] }),
    'docs/scene/parts/a.json': json([{ $include: './b.json' }]),
    'docs/scene/parts/b.json': json([{ $include: './a.json' }]),
  })
  assert.equal(cyclic.diagnostics[0].code, 'scene.include.cycle')
  assert.match(cyclic.diagnostics[0].message, /parts\/b\.json → docs\/scene\/parts\/a\.json/)

  const ladder = { [ENTRY]: json({ modules: [{ $include: './parts/d1.json' }] }) }
  for (let level = 1; level <= 20; level += 1) {
    ladder[`docs/scene/parts/d${level}.json`] = level === 20 ? json([{ id: 'frontend', src: './modules/frontend.svg' }]) : json([{ $include: `./d${level + 1}.json` }])
  }
  const deep = await expand(ladder)
  assert.equal(deep.diagnostics[0].code, 'scene.include.depth-exceeded')
  // 第 9 层不再往下读：深度闸生效时 d8 已经拿到，d9 起被拒绝
  assert.equal(
    deep.dependencies.some((file) => file.endsWith('d8.json')),
    true,
  )
  assert.equal(
    deep.dependencies.some((file) => file.endsWith('d9.json')),
    false,
  )
})

test('展开后的清单不再含有 $include，Parser 按片段目录解析引用', async () => {
  const files = {
    [ENTRY]: `{
      // 只留骨架：具体清单在 parts/ 里分片维护
      "type": "workbench-yscene",
      "schemaVersion": 1,
      "scene": { "id": "architecture", "layout": { "mode": "manual" } },
      "modules": [{ "$include": "./parts/frontend.modules.json" }],
      "instances": [{ "$include": "./parts/frontend.instances.json" }],
      "edges": [{ "$include": "./parts/frontend.edges.json" }],
      "interactions": [{ "$include": "./parts/frontend.interactions.json" }],
    }`,
    'docs/scene/parts/frontend.modules.json': `[
      { "id": "frontend", "src": "../modules/frontend.svg", "viewBox": "0 0 480 260", "ports": { "api": { "x": 480, "y": 130 } } },
      { "id": "backend", "src": "../modules/backend.svg", "viewBox": "0 0 480 260", "ports": { "api": { "x": 0, "y": 130 } } },
    ]`,
    'docs/scene/parts/frontend.instances.json': `[
      { "id": "frontend-main", "module": "frontend", "position": { "x": 0, "y": 0 }, "size": { "width": 480, "height": 260 } },
      { "id": "backend-main", "module": "backend", "position": { "x": 800, "y": 0 }, "size": { "width": 480, "height": 260 } },
    ]`,
    'docs/scene/parts/frontend.edges.json': json([{ id: 'api', from: { instance: 'frontend-main', port: 'api' }, to: { instance: 'backend-main', port: 'api' }, label: 'HTTP' }]),
    'docs/scene/parts/frontend.interactions.json': json([{ target: { instance: 'frontend-main', element: 'login' }, event: 'click', action: 'open-inspector', payload: { document: '../details/frontend.md' } }]),
  }

  const expanded = await expand(files)
  assert.deepEqual(expanded.diagnostics, [])
  assert.equal(JSON.stringify(expanded.manifest).includes('$include'), false)

  const result = parseSceneManifest({ manifest: expanded.manifest, sceneRelativePath: ENTRY, origins: expanded.origins })
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics))
  // ../modules/*.svg 相对 parts/ 目录，而不是入口所在目录
  assert.equal(result.graph.modules[0].src, 'docs/scene/modules/frontend.svg')
  // 动作执行时只需项目相对路径，片段目录差异已在解析阶段消化掉
  assert.equal(result.graph.interactions[0].payload.document, 'docs/scene/details/frontend.md')
  assert.deepEqual(
    result.graph.edges.map((edge) => edge.id),
    ['api'],
  )

  const resources = collectSceneResources(result.graph, ENTRY, { sources: createSceneSourceResolver(expanded.origins, ENTRY), includedFiles: expanded.dependencies })
  const byKey = new Map(resources.map((resource) => [resource.kind + ':' + resource.path, resource]))
  assert.equal(byKey.has('include:docs/scene/parts/frontend.modules.json'), true)
  assert.equal(byKey.has('module:docs/scene/modules/backend.svg'), true)
  // 交互挂的文档同样按片段目录折算，并记住是哪个片段声明的
  const inspectorDoc = byKey.get('inspector-document:docs/scene/details/frontend.md')
  assert.equal(inspectorDoc !== undefined, true)
  assert.deepEqual(inspectorDoc.declaredBy, ['docs/scene/parts/frontend.interactions.json'])
  assert.equal(byKey.get('include:docs/scene/parts/frontend.modules.json').declaredBy[0], 'docs/scene/parts/frontend.modules.json')
})

test('片段里的字段写错时，诊断指回片段文件与条目序号', async () => {
  const expanded = await expand({
    [ENTRY]: json({ modules: [{ $include: './parts/modules.json' }], instances: [{ id: 'a', module: 'frontend', position: { x: 0, y: 0 } }], edges: [] }),
    'docs/scene/parts/modules.json': json([{ id: 'frontend', src: './m.svg', positions: { x: 1, y: 1 } }]),
  })
  const result = parseSceneManifest({ manifest: expanded.manifest, sceneRelativePath: ENTRY, origins: expanded.origins })
  assert.equal(result.ok, false)
  const issue = result.diagnostics.find((diagnostic) => diagnostic.code === 'schema.unknown-field')
  assert.equal(issue.file, 'docs/scene/parts/modules.json')
  assert.match(issue.message, /docs\/scene\/parts\/modules\.json · 第 1 条/)
})
