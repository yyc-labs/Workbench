import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentRuntimePreferencesStore } = loadTsModule('src/core/electron/main/agent-runtime/preferences.ts')

async function withDir(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-prefs-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('模式偏好: 文件缺失按空处理，写入后可重新加载', async () => {
  await withDir(async (root) => {
    const file = join(root, 'preferences.json')
    const store = new AgentRuntimePreferencesStore(file)
    await store.load()
    assert.equal(store.modeFor('qodercn'), undefined)

    await store.setMode('qodercn', 'ask')
    assert.equal(store.modeFor('qodercn'), 'ask')

    const reloaded = new AgentRuntimePreferencesStore(file)
    await reloaded.load()
    assert.equal(reloaded.modeFor('qodercn'), 'ask')
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 1, modes: { qodercn: 'ask' }, models: {} })
  })
})

test('模型偏好: 与模式同文件持久化，旧文件缺 models 字段按空处理', async () => {
  await withDir(async (root) => {
    const file = join(root, 'preferences.json')
    await writeFile(file, JSON.stringify({ version: 1, modes: { qodercn: 'ask' } }), 'utf8')
    const store = new AgentRuntimePreferencesStore(file)
    await store.load()
    assert.equal(store.modelFor('qodercn'), undefined)

    await store.setModel('qodercn', 'qfmodel')
    assert.equal(store.modelFor('qodercn'), 'qfmodel')
    assert.equal(store.modeFor('qodercn'), 'ask')

    const reloaded = new AgentRuntimePreferencesStore(file)
    await reloaded.load()
    assert.equal(reloaded.modelFor('qodercn'), 'qfmodel')
    assert.equal(reloaded.modeFor('qodercn'), 'ask')
  })
})

test('模式偏好: 损坏或非法内容不影响启动', async () => {
  await withDir(async (root) => {
    const file = join(root, 'preferences.json')
    await writeFile(file, '{not json', 'utf8')
    const broken = new AgentRuntimePreferencesStore(file)
    await broken.load()
    assert.equal(broken.modeFor('qodercn'), undefined)
    await broken.setMode('qodercn', 'agent')
    assert.equal(broken.modeFor('qodercn'), 'agent')

    await writeFile(file, JSON.stringify({ version: 1, modes: { qodercn: 1, codebuddy: 'ask', '': 'x' } }), 'utf8')
    const filtered = new AgentRuntimePreferencesStore(file)
    await filtered.load()
    assert.equal(filtered.modeFor('qodercn'), undefined)
    assert.equal(filtered.modeFor('codebuddy'), 'ask')
  })
})
