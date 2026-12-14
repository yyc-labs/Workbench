import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { applySubagentPatch, upsertSubagentLink, patchSubagentLink, detachSubagentLink, inheritSubagentDirectories, isChildOf, childSessionRefs } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-tree.ts')

const parent = { agentId: 'a', connectionId: 'c', projectId: 'p', sessionId: 'parent' }
const child = { ...parent, sessionId: 'child' }

test('applySubagentPatch: 缺省不变、null 清除、canCancel 整体替换', () => {
  const current = { title: '标题', description: '描述', canCancel: true, cwd: 'D:/p', additionalDirectories: ['D:/x'] }
  const patched = applySubagentPatch(current, { title: null, additionalDirectories: null, canCancel: false })
  assert.equal(patched.title, undefined)
  assert.equal(patched.description, '描述')
  assert.equal(patched.cwd, 'D:/p')
  assert.equal(patched.additionalDirectories, undefined)
  assert.equal(patched.canCancel, false)
  assert.equal(current.title, '标题')
})

test('upsertSubagentLink / patchSubagentLink: 按会话身份 upsert', () => {
  let links = upsertSubagentLink([], { session: child, association: { canCancel: false } })
  links = upsertSubagentLink(links, { session: { ...child }, association: { canCancel: true, title: '新' } })
  assert.equal(links.length, 1)
  assert.equal(links[0].association.canCancel, true)

  links = patchSubagentLink(links, child, { description: '描述' })
  assert.equal(links[0].association.description, '描述')
  assert.equal(links[0].association.canCancel, true)
})

test('detachSubagentLink: 只 detach 视图', () => {
  const links = [{ session: child, association: { canCancel: true } }]
  assert.deepEqual(detachSubagentLink(links, child), [])
  assert.equal(links.length, 1)
})

test('inheritSubagentDirectories: cwd 与 additionalDirectories 独立继承', () => {
  const inherited = inheritSubagentDirectories({ cwd: 'D:/child' }, { cwd: 'D:/parent', additionalDirectories: ['D:/p'] })
  assert.equal(inherited.cwd, 'D:/child')
  assert.deepEqual(inherited.additionalDirectories, ['D:/p'])

  const full = inheritSubagentDirectories({}, { cwd: 'D:/parent', additionalDirectories: ['D:/p'] })
  assert.equal(full.cwd, 'D:/parent')
  assert.deepEqual(full.additionalDirectories, ['D:/p'])
})

test('isChildOf / childSessionRefs', () => {
  const meta = { ref: child, parent, title: 'c', state: 'active', connection: 'ready', auth: 'unknown', turn: { status: 'idle' }, capabilities: {}, createdAt: 1, updatedAt: 1, children: [] }
  assert.equal(isChildOf(meta, parent), true)
  assert.equal(isChildOf(meta, { ...parent, sessionId: 'other' }), false)
  assert.deepEqual(childSessionRefs(parent, [{ session: child, association: { canCancel: false } }]), [child])
})
