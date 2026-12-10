import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { orderProjectsByLastSession } = loadTsModule('mobile/src/lib/projectDisplay.ts')

const project = (id) => ({ id, name: `P-${id}`, path: `/w/${id}` })
const thread = (projectId, updatedAt, extra = {}) => ({ id: `${projectId}-${updatedAt}`, projectId, updatedAt, ...extra })

test('按项目最后一次会话倒序，不跟电脑端项目顺序走', () => {
  const projects = [project('a'), project('b'), project('c')]
  const threads = [thread('a', 100), thread('b', 300), thread('c', 200)]
  assert.deepEqual(
    orderProjectsByLastSession(projects, threads).map((item) => item.id),
    ['b', 'c', 'a'],
  )
})

test('同一项目多条会话取最新那条，不受数组顺序影响', () => {
  const projects = [project('a'), project('b')]
  const threads = [thread('a', 500), thread('a', 50), thread('b', 400)]
  assert.deepEqual(
    orderProjectsByLastSession(projects, threads).map((item) => item.id),
    ['a', 'b'],
  )
})

test('已归档会话不算「最后会话」', () => {
  const projects = [project('a'), project('b')]
  const threads = [thread('a', 900, { archivedAt: 950 }), thread('b', 400)]
  assert.deepEqual(
    orderProjectsByLastSession(projects, threads).map((item) => item.id),
    ['b', 'a'],
  )
})

test('没有会话的项目置底，并保持传入顺序', () => {
  const projects = [project('x'), project('a'), project('y'), project('b')]
  const threads = [thread('a', 100), thread('b', 200)]
  assert.deepEqual(
    orderProjectsByLastSession(projects, threads).map((item) => item.id),
    ['b', 'a', 'x', 'y'],
  )
})

test('全部没有会话时顺序原样返回', () => {
  const projects = [project('a'), project('b'), project('c')]
  assert.deepEqual(
    orderProjectsByLastSession(projects, []).map((item) => item.id),
    ['a', 'b', 'c'],
  )
})

test('运行中的会话不会把项目选择器顶来顶去', () => {
  const projects = [project('a'), project('b')]
  // a 项目有一条会话正在跑（开跑时间 200），状态事件把 updatedAt 顶到了 999，
  // 但 b 项目最后一轮是 500 结束的，所以 b 仍然在前。
  const threads = [{ ...thread('a', 999), status: 'running', activeRunStartedAt: 200 }, thread('b', 500)]
  assert.deepEqual(
    orderProjectsByLastSession(projects, threads).map((item) => item.id),
    ['b', 'a'],
  )
})
