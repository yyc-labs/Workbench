import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { planHistoryJumps, selectHistoryTarget, selectHistoryTrail } = loadTsModule('src/core/renderer/lib/routeHistoryJump.ts')

function stack(entries, index = entries.length - 1) {
  return { entries, index }
}

function marks(targets) {
  return targets.map((target) => `${target.path}:${target.action}:${target.delta}`)
}

test('real history is listed before anything supplemented', () => {
  const plan = planHistoryJumps(stack(['/', '/learning', '/project/p1/code'], 1), '/learning')
  assert.equal(plan.currentPath, '/learning')
  assert.deepEqual(marks(plan.back), ['/:push:0'], '首页那格不占历史位，退到底由末格补出来')
  assert.deepEqual(marks(plan.forward), ['/project/p1/code:delta:1', '/preview:push:0', '/settings/general:push:0'])
})

test('a project pane continues through its siblings, then the top-level pages', () => {
  const plan = planHistoryJumps(stack(['/project/p1/code']), '/project/p1/code')
  assert.deepEqual(marks(plan.back), ['/:push:0'])
  assert.deepEqual(
    plan.forward.map((target) => target.path),
    ['/project/p1/aicommit', '/project/p1/transcript', '/project/p1/sessions', '/project/p1/requirements', '/project/p1/agent', '/learning', '/preview', '/settings/general'],
  )
  assert.deepEqual(
    plan.forward.map((target) => target.action),
    ['replace', 'replace', 'replace', 'replace', 'replace', 'push', 'push', 'push'],
    'pane switches replace, other pages push as new history',
  )
  assert.deepEqual(
    plan.forward.map((target) => target.pane),
    ['aicommit', 'transcript', 'sessions', 'requirements', 'agent', null, null, null],
  )
})

test('panes before the current one read as the backward direction', () => {
  const plan = planHistoryJumps(stack(['/project/p1/sessions']), '/project/p1/sessions')
  assert.deepEqual(
    plan.back.map((target) => target.path),
    ['/project/p1/transcript', '/project/p1/aicommit', '/project/p1/code', '/'],
  )
  assert.deepEqual(
    plan.forward.map((target) => target.path),
    ['/project/p1/requirements', '/project/p1/agent', '/learning', '/preview', '/settings/general'],
  )
})

test('the home page is supplemented with the other top-level pages', () => {
  const plan = planHistoryJumps(stack(['/']), '/')
  assert.deepEqual(plan.back, [])
  assert.deepEqual(marks(plan.forward), ['/learning:push:0', '/preview:push:0', '/settings/general:push:0'])
})

test('the git alias sits on the aicommit slot instead of offering itself as a target', () => {
  const plan = planHistoryJumps(stack(['/project/p1/git']), '/project/p1/git')
  assert.deepEqual(
    plan.back.map((target) => target.path),
    ['/project/p1/code', '/'],
  )
  assert.deepEqual(
    plan.forward.map((target) => target.pane),
    ['transcript', 'sessions', 'requirements', 'agent', null, null, null],
  )
})

test('pages already in history are not duplicated as structure targets', () => {
  const plan = planHistoryJumps(stack(['/', '/preview', '/project/p1/code'], 2), '/project/p1/code')
  assert.deepEqual(
    plan.back.map((target) => `${target.path}:${target.delta}`),
    ['/preview:-1', '/:0'],
    'preview 是真实历史格；首页不占位，末格的位移记 0（走导航而非栈内位移）',
  )
  assert.deepEqual(
    plan.forward.map((target) => target.path),
    ['/project/p1/aicommit', '/project/p1/transcript', '/project/p1/sessions', '/project/p1/requirements', '/project/p1/agent', '/learning', '/settings/general'],
  )
})

test('home never takes a slot of its own', () => {
  const onHome = planHistoryJumps(stack(['/', '/learning', '/']), '/')
  assert.deepEqual(marks(onHome.back), ['/learning:delta:-1'], '栈里紧邻的首页格跳过，位移仍按原始栈算')
  assert.deepEqual(marks(onHome.forward), ['/preview:push:0', '/settings/general:push:0'], '前进方向同样跳过栈里更靠后的首页格')

  const fromProject = planHistoryJumps(stack(['/', '/learning', '/project/p1/code'], 2), '/project/p1/code')
  assert.deepEqual(marks(fromProject.back), ['/learning:delta:-1', '/:push:0'], '首页那一格换成末格补位，落点仍是首页')
  assert.deepEqual(selectHistoryTrail(fromProject, 'back', 2), ['/learning'], '链路中途也不再出现首页')
})

test('selectHistoryTarget clamps to the farthest target in that direction', () => {
  const plan = planHistoryJumps(stack(['/project/p1/code']), '/project/p1/code')
  assert.equal(selectHistoryTarget(plan, 'forward', 9).path, '/settings/general')
  assert.equal(selectHistoryTarget(plan, 'forward', 1).pane, 'aicommit')
  assert.equal(selectHistoryTarget(plan, 'forward', 0), null)
  assert.equal(selectHistoryTarget(plan, 'back', 2).path, '/')
})

test('the trail lists the pages crossed between the current one and the target', () => {
  const plan = planHistoryJumps(stack(['/project/p1/code']), '/project/p1/code')
  assert.deepEqual(selectHistoryTrail(plan, 'forward', 1), [], 'a single step crosses nothing')
  assert.deepEqual(selectHistoryTrail(plan, 'forward', 3), ['/project/p1/aicommit', '/project/p1/transcript'], 'ordered outward from the current page')
  assert.deepEqual(selectHistoryTrail(plan, 'forward', 6), ['/project/p1/aicommit', '/project/p1/transcript', '/project/p1/sessions', '/project/p1/requirements', '/project/p1/agent'])
  assert.deepEqual(selectHistoryTrail(plan, 'forward', 7), ['/project/p1/aicommit', '/project/p1/transcript', '/project/p1/sessions', '/project/p1/requirements', '/project/p1/agent', '/learning'])
  assert.deepEqual(selectHistoryTrail(plan, 'forward', 8), ['/project/p1/aicommit', '/project/p1/transcript', '/project/p1/sessions', '/project/p1/requirements', '/project/p1/agent', '/learning', '/preview'])
  assert.deepEqual(selectHistoryTrail(plan, 'back', 2), [], 'the backward direction only has one page, so nothing sits between')
})

test('on home with a non-default tab, the first step back returns that tab', () => {
  const plan = planHistoryJumps(stack(['/']), '/', { current: { type: 'running' }, defaultFilter: undefined })
  assert.deepEqual(marks(plan.back), ['/:homeDefault:0'], 'the tab switch is a state, so history has no entry for it')
  assert.equal(selectHistoryTarget(plan, 'back', 1).action, 'homeDefault')
})

test('the default tab is not offered as a step back', () => {
  assert.deepEqual(planHistoryJumps(stack(['/']), '/', { current: { type: 'all' }, defaultFilter: undefined }).back, [], 'no startup default means the all tab is the default')
  assert.deepEqual(planHistoryJumps(stack(['/']), '/', { current: { type: 'tag', tagId: 't1' }, defaultFilter: { type: 'tag', tagId: 't1' } }).back, [])
  assert.deepEqual(planHistoryJumps(stack(['/']), '/', { current: { type: 'folder', folderId: 'f2' }, defaultFilter: { type: 'folder', folderId: 'f1' } }).back.length, 1, 'folders compare by id')
})

test('the tab reset precedes real history because it is the more recent state', () => {
  const plan = planHistoryJumps(stack(['/learning', '/']), '/', { current: { type: 'pinned' }, defaultFilter: { type: 'all' } })
  assert.deepEqual(marks(plan.back), ['/:homeDefault:0', '/learning:delta:-1', '/:homeDefault:0'], '第一格切回默认标签，退过自己的历史之后末格还是首页默认标签')
  assert.deepEqual(selectHistoryTrail(plan, 'back', 2), ['/'], 'two steps pass through the home cell')
  assert.deepEqual(selectHistoryTrail(plan, 'back', 3), ['/', '/learning'], 'the terminal home cell sits past all of it')
})

test('away from home the tab state adds nothing', () => {
  const plan = planHistoryJumps(stack(['/project/p1/code']), '/project/p1/code', { current: { type: 'running' }, defaultFilter: { type: 'all' } })
  assert.deepEqual(marks(plan.back), ['/:push:0'])
})

test('the deepest backward step lands on home even when history bottoms out elsewhere', () => {
  const plan = planHistoryJumps(stack(['/project/p1/code', '/', '/project/p2/code']), '/project/p2/code')
  assert.deepEqual(marks(plan.back), ['/project/p1/code:delta:-2', '/:push:0'], '历史里的首页格跳过，最远那格由补位给出')
  assert.equal(selectHistoryTarget(plan, 'back', 9).path, '/', '超过格数时钳到最后一格，落点仍是首页')
})

test('home itself does not get a terminal cell appended', () => {
  assert.deepEqual(planHistoryJumps(stack(['/', '/project/p1/code'], 0), '/').back, [])
  assert.deepEqual(marks(planHistoryJumps(stack(['/'], 0), '/', { current: { type: 'tag', tagId: 't1' }, defaultFilter: { type: 'all' } }).back), ['/:homeDefault:0'])
})

test('home on a non-default tab keeps a terminal home cell past its own history', () => {
  const offDefault = { current: { type: 'folder', folderId: 'f1' }, defaultFilter: { type: 'all' } }
  const plan = planHistoryJumps(stack(['/project/p1/code', '/'], 1), '/', offDefault)
  assert.deepEqual(marks(plan.back), ['/:homeDefault:0', '/project/p1/code:delta:-1', '/:homeDefault:0'], '第一格切回默认标签，滑过自己的历史之后最远那格还是首页默认标签')
})
