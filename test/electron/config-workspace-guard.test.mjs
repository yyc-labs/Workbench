import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { isDestructiveEmptyWorkspaceSnapshot } = loadTsModule('src/core/electron/main/config/config-workspace-guard.ts')

const saved = [{ path: 'D:/repos/app' }]

test('空项目列表且无删除记录：判定为破坏性快照', () => {
  assert.equal(isDestructiveEmptyWorkspaceSnapshot({ projects: [], folders: [], tags: [], removedProjects: [] }, { projects: saved }), true)
  assert.equal(isDestructiveEmptyWorkspaceSnapshot({ projects: [] }, { projects: saved }), true)
})

test('携带 removedProjects 记录的清空属于正常删除', () => {
  assert.equal(isDestructiveEmptyWorkspaceSnapshot({ projects: [], removedProjects: [{ path: 'D:/repos/app' }] }, { projects: saved }), false)
})

test('非空列表或当前本就为空时不拦截', () => {
  assert.equal(isDestructiveEmptyWorkspaceSnapshot({ projects: saved }, { projects: saved }), false)
  assert.equal(isDestructiveEmptyWorkspaceSnapshot({ folders: [], tags: [] }, { projects: saved }), false)
  assert.equal(isDestructiveEmptyWorkspaceSnapshot({ projects: [] }, { projects: [] }), false)
})
