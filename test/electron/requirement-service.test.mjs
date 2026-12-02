import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createRequirementService } = loadTsModule('src/core/electron/main/requirement/requirementService.ts')

function fakeRepository() {
  const files = new Map()
  return {
    files,
    dirPath: () => '/repo/.yworkbench/requirements',
    ensureStorage: async () => '/repo/.yworkbench/requirements',
    list: async () => [...files.values()],
    get: async (_projectPath, id) => files.get(id) ?? null,
    save: async (_projectPath, requirement) => {
      files.set(requirement.id, requirement)
    },
    remove: async (_projectPath, id) => files.delete(id),
  }
}

function makeService(overrides = {}) {
  const repository = fakeRepository()
  const service = createRequirementService({
    repository,
    getProjectPathById: (id) => (id === 'p1' ? '/repo' : null),
    listProjects: () => [{ projectId: 'p1', projectPath: '/repo' }],
    loadConfig: () => ({}),
    emitFilesChanged: () => {},
    ...overrides,
  })
  return { service, repository }
}

test('create trims input, stamps defaults and rejects unregistered projects', async () => {
  const { service } = makeService()
  const created = await service.create({ projectId: 'p1', title: ' 记一条需求 ', tags: ['a', ' a ', '', 1] })
  assert.equal(created.title, '记一条需求')
  assert.deepEqual(created.tags, ['a'])
  assert.equal(created.status, 'todo')
  assert.equal(created.projectId, 'p1')
  assert.match(created.id, /^记一条需求-[0-9a-z]{1,6}$/)

  await assert.rejects(() => service.create({ projectId: 'missing', title: 'x' }), /not registered/)
  await assert.rejects(() => service.create({ projectId: 'p1', title: '   ' }), /title is required/)
})

test('the same title twice produces two readable files', async () => {
  const { service, repository } = makeService()
  const first = await service.create({ projectId: 'p1', title: '导出记录' })
  const second = await service.create({ projectId: 'p1', title: '导出记录' })
  assert.ok(first.id.startsWith('导出记录-'), first.id)
  assert.notEqual(first.id, second.id)
  assert.equal(repository.files.size, 2)
})

test('scheduling promotes todo and clearing demotes back', async () => {
  const { service } = makeService()
  const created = await service.create({ projectId: 'p1', title: '导出记录' })
  const scheduled = await service.schedule({ projectId: 'p1', id: created.id, mode: 'tonight' })
  assert.equal(scheduled.status, 'scheduled')
  assert.ok(scheduled.scheduledAt !== null)
  assert.equal(new Date(scheduled.scheduledAt).getHours(), 20)

  const cleared = await service.schedule({ projectId: 'p1', id: created.id, mode: 'clear' })
  assert.equal(cleared.status, 'todo')
  assert.equal(cleared.scheduledAt, null)
})

test('closing a requirement survives a later schedule edit', async () => {
  const { service } = makeService()
  const created = await service.create({ projectId: 'p1', title: '不做了', scheduledAt: Date.now() })
  assert.equal(created.status, 'scheduled')

  const dropped = await service.setStatus({ projectId: 'p1', id: created.id, status: 'dropped' })
  assert.equal(dropped.status, 'dropped')

  const rescheduled = await service.schedule({ projectId: 'p1', id: created.id, mode: 'tomorrow' })
  assert.equal(rescheduled.status, 'dropped')
})

test('update refuses an illegal status jump but allows the documented edge', async () => {
  const { service } = makeService()
  const created = await service.create({ projectId: 'p1', title: '派发后回收' })
  await assert.rejects(() => service.update({ projectId: 'p1', id: created.id, patch: { status: 'verifying' } }), /Cannot move a requirement/)

  await service.setStatus({ projectId: 'p1', id: created.id, status: 'dispatched' })
  const verifying = await service.setStatus({ projectId: 'p1', id: created.id, status: 'verifying' })
  assert.equal(verifying.status, 'verifying')
})

test('derived links and excerpt follow the body on every write', async () => {
  const { service, repository } = makeService()
  const created = await service.create({ projectId: 'p1', title: '带引用', contentMd: '见 [src/a.ts](src/a.ts)' })
  assert.deepEqual(created.links, [{ label: 'src/a.ts', href: 'src/a.ts' }])
  assert.equal(created.excerpt, '见 src/a.ts')
  assert.equal(repository.files.get(created.id).links.length, 1)

  const edited = await service.update({ projectId: 'p1', id: created.id, patch: { contentMd: '只剩纯文本' } })
  assert.deepEqual(edited.links, [])
  assert.equal(edited.excerpt, '只剩纯文本')
})

test('dispatch marks dispatched only when the runtime actually starts', async () => {
  const auto = makeService({ startTargetRuntime: async () => true })
  const first = await auto.service.create({ projectId: 'p1', title: '自动派发' })
  const ok = await auto.service.dispatch({ projectId: 'p1', id: first.id, agent: 'claude' })
  assert.equal(ok.ok, true)
  assert.equal(ok.mechanism, 'prompt-injection')
  assert.equal(ok.requirement.status, 'dispatched')
  assert.equal(ok.requirement.dispatch.launched, true)
  assert.equal(ok.packagePath, `/repo/.yworkbench/requirements/${first.id}.md`)
  assert.match(ok.prompt, new RegExp(first.id))

  const failing = makeService({
    startTargetRuntime: async () => {
      throw new Error('pty missing')
    },
  })
  const second = await failing.service.create({ projectId: 'p1', title: '降级派发' })
  const failed = await failing.service.dispatch({ projectId: 'p1', id: second.id, agent: 'claude' })
  assert.equal(failed.ok, false)
  assert.equal(failed.mechanism, 'manual')
  assert.equal(failed.error, 'pty missing')
  assert.equal(failed.requirement.status, 'todo')
  assert.ok(failed.prompt.includes(second.title))

  const unavailable = makeService()
  const third = await unavailable.service.create({ projectId: 'p1', title: '无启动器' })
  const degraded = await unavailable.service.dispatch({ projectId: 'p1', id: third.id, agent: 'claude' })
  assert.equal(degraded.launched, false)
  assert.match(degraded.error, /Runtime launcher is unavailable/)
})

test('dispatch via the built-in agent binds the chat id instead of launching a CLI', async () => {
  const calls = []
  const { service } = makeService({
    startLocalAgentRun: async (input) => {
      calls.push(input)
      return { ok: true, threadId: input.threadId ?? 'thread-new' }
    },
  })
  const created = await service.create({ projectId: 'p1', title: '内置派发' })
  const result = await service.dispatch({ projectId: 'p1', id: created.id, agent: 'local-agent', via: 'local-agent', threadId: 'thread-9' })

  assert.equal(result.ok, true)
  assert.equal(result.mechanism, 'local-agent')
  assert.equal(result.threadId, 'thread-9')
  assert.equal(result.requirement.status, 'dispatched')
  assert.equal(result.requirement.dispatch.threadId, 'thread-9')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].threadId, 'thread-9')
  assert.match(calls[0].prompt, new RegExp(created.id))

  const failing = makeService({ startLocalAgentRun: async () => ({ ok: false, error: 'no model' }) })
  const second = await failing.service.create({ projectId: 'p1', title: '内置失败' })
  const failed = await failing.service.dispatch({ projectId: 'p1', id: second.id, agent: 'local-agent', via: 'local-agent' })
  assert.equal(failed.ok, false)
  assert.equal(failed.mechanism, 'manual')
  assert.equal(failed.error, 'no model')
  assert.equal(failed.requirement.dispatch.threadId, undefined)
})

test('previewPrompt matches what dispatch sends', async () => {
  const { service } = makeService({ startTargetRuntime: async () => true })
  const created = await service.create({ projectId: 'p1', title: '对齐 prompt', contentMd: '正文' })
  const preview = await service.previewPrompt('p1', created.id)
  const result = await service.dispatch({ projectId: 'p1', id: created.id, agent: 'claude' })
  assert.equal(preview, result.prompt)
})

test('generateMeta 未配置通道时不 throw，返回失败原因与兜底猜测', async () => {
  const { service } = makeService()
  const result = await service.generateMeta({ projectId: 'p1', description: '明天修复登录报错，很紧急', source: 'model' })
  assert.equal(result.ok, false)
  assert.equal(result.meta, null)
  assert.equal(result.source, 'model')
  assert.match(result.error, /模型通道未配置/)
  assert.equal(result.fallback.priority, 'high')
  assert.equal(result.fallback.scheduleMode, 'tomorrow')
  assert.match(result.fallback.title, /登录/)

  const missingProject = await service.generateMeta({ projectId: 'nope', description: '随便一条', source: 'cli' })
  assert.equal(missingProject.ok, false)
  assert.equal(missingProject.source, 'cli')
  assert.ok(missingProject.fallback.title.length > 0)
})

test('create 支持排期档位并让状态与排期保持一致', async () => {
  const { service } = makeService()
  const created = await service.create({ projectId: 'p1', title: '带档期的需求', scheduleMode: 'tomorrow' })
  assert.equal(created.status, 'scheduled')
  assert.ok(created.scheduledAt > Date.now())
})
