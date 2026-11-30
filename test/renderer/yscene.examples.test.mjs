import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { validateScene } = loadTsModule('src/core/domain/yscene/validate.ts')
const { composeScene } = loadTsModule('src/core/domain/yscene/compose.ts')

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const exampleDir = 'docs/examples/yscene'

/** 示例场景是文档的一部分：协议演进后如果跑不通，这个测试比人眼先看出来。 */
function readExample(name) {
  return readFileSync(resolve(repoRoot, exampleDir, name), 'utf8')
}

async function loadExample(name) {
  const sceneRelativePath = `${exampleDir}/${name}`
  const result = await validateScene({
    source: readExample(name),
    sceneRelativePath,
    readFile: (relativePath) => Promise.resolve(readFileSync(resolve(repoRoot, relativePath), 'utf8')),
  })
  return { ...result, sceneRelativePath }
}

function errorsOf(result) {
  return result.diagnostics.filter((d) => d.level === 'error')
}

const names = readdirSync(resolve(repoRoot, exampleDir))
  .filter((name) => name.endsWith('.yscene'))
  .sort()

test('示例场景全部通过结构 + 语义校验', async () => {
  assert.ok(names.includes('pipeline.yscene'), '缺少自动布局 / 多类型模块示例')
  for (const name of names) {
    const result = await loadExample(name)
    assert.deepEqual(errorsOf(result), [], `${name} 不应有 error 诊断`)
    assert.ok(result.graph, `${name} 应能构建 Scene Graph`)
  }
})

test('示例里的 text / mermaid 模块源文件真实存在', async () => {
  const result = await loadExample('pipeline.yscene')
  const textual = result.graph.modules.filter((module) => module.type !== 'svg')
  assert.deepEqual(
    textual.map((module) => module.type),
    ['text', 'mermaid'],
  )
  for (const module of textual) {
    assert.ok(existsSync(resolve(repoRoot, module.src)), `${module.src} 缺失会让这一格永久降级成错误占位`)
  }
})

test('pipeline 示例带齐分组、自动布局与跨场景出口桩', async () => {
  const result = await loadExample('pipeline.yscene')
  const graph = result.graph
  assert.equal(graph.layoutMode, 'auto')
  assert.deepEqual(graph.autoLayout, { direction: 'right', nodeNodeSpacing: 160 })
  assert.deepEqual(
    graph.groups.map((group) => [group.id, group.instanceIds.length]),
    [
      ['control-plane', 2],
      ['run-plane', 3],
    ],
  )
  const stub = graph.edges.find((edge) => edge.to.kind === 'scene')
  assert.ok(stub, '应有一条跨场景出口桩')

  // 模块未加载时 compose 只出分组与包围盒，这里确认场景结构本身能进绘制管线。
  const composed = composeScene(graph, new Map())
  assert.equal(composed.groups.length, 2)
  assert.equal(composed.edges.length, 0, '模块未就绪时连线自动隐藏')
  assert.ok(composed.diagnostics.every((d) => d.level !== 'error'))
})
