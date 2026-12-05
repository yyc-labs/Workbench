import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { memorySaveTool } = loadTsModule('src/core/electron/main/local-agent/tools/memory-tools.ts')

const APPROVE = '写入用户记忆'
const DECLINE = '不写入'

async function makeRoots() {
  const root = await mkdtemp(join(tmpdir(), 'agent-memory-tool-'))
  return { root, projectPath: join(root, 'project'), homeDir: join(root, 'home') }
}

function makeContext({ projectPath, homeDir, answers = null, asks = [], writes = [] }) {
  return {
    projectPath,
    homeDir,
    askUser: async (input) => {
      asks.push(input)
      return answers === null ? null : { answers, supplement: null }
    },
    prepareWrite: async (input) => {
      writes.push(input)
      return writes.length
    },
  }
}

const projectMemoryPath = (projectPath) => join(projectPath, '.yworkbench', 'memory', 'MEMORY.md')
const userMemoryPath = (homeDir) => join(homeDir, '.yworkbench', 'agent-memory', 'MEMORY.md')

test('memory_save creates the project memory file with a gitignore next to it', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const writes = []
    const result = await memorySaveTool({ scope: 'project', title: '先跑 test 再跑 build' }, makeContext({ projectPath, homeDir, writes }))

    assert.equal(result.ok, true)
    assert.equal(result.data.updated, false)
    assert.equal(result.data.entries, 1)

    const content = await readFile(projectMemoryPath(projectPath), 'utf8')
    assert.match(content, /## 先跑 test 再跑 build/)

    // 记忆不该被提交进仓库。
    const ignore = await readFile(join(projectPath, '.yworkbench', 'memory', '.gitignore'), 'utf8')
    assert.equal(ignore, '*\n!.gitignore\n')

    // 落盘前先入改动列表：文件本来不存在，备份记为新建。
    assert.equal(writes.length, 1)
    assert.equal(writes[0].scope, 'project')
    assert.equal(writes[0].backupContent, null)
    assert.equal(writes[0].path, join('.yworkbench', 'memory', 'MEMORY.md'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save updates the same title in place and keeps other entries', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const context = makeContext({ projectPath, homeDir })
    await memorySaveTool({ scope: 'project', title: '先跑 test' }, context)
    await memorySaveTool({ scope: 'project', title: '先跑 build' }, context)
    const result = await memorySaveTool({ scope: 'project', title: '先跑 test', body: '失败要修' }, context)

    assert.equal(result.data.updated, true)
    assert.equal(result.data.entries, 2)
    const content = await readFile(projectMemoryPath(projectPath), 'utf8')
    assert.equal(content.match(/## 先跑 test/g)?.length, 1)
    assert.match(content, /失败要修/)
    assert.match(content, /## 先跑 build/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save skips the write when the entry is already up to date', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const writes = []
    const context = makeContext({ projectPath, homeDir, writes })
    await memorySaveTool({ scope: 'project', title: '先跑 test', body: '原因' }, context)
    const before = await readFile(projectMemoryPath(projectPath), 'utf8')

    const result = await memorySaveTool({ scope: 'project', title: '先跑 test', body: '原因' }, context)
    assert.equal(result.data.unchanged, true)
    // 重复记忆不该造出第二条改动记录，也不该改写文件。
    assert.equal(writes.length, 1)
    assert.equal(await readFile(projectMemoryPath(projectPath), 'utf8'), before)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save asks the user before writing user memory', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const asks = []
    const result = await memorySaveTool({ scope: 'user', title: '用中文回复', body: '偏好中文' }, makeContext({ projectPath, homeDir, asks, answers: [[APPROVE]] }))

    assert.equal(result.ok, true)
    assert.equal(result.data.entries, 1)
    // 确认卡要带上将要写入的内容，人才能真的判断。
    assert.equal(asks.length, 1)
    assert.match(asks[0].questions[0].question, /用中文回复/)
    assert.match(asks[0].questions[0].question, /偏好中文/)
    assert.deepEqual(asks[0].questions[0].options, [APPROVE, DECLINE])

    const content = await readFile(userMemoryPath(homeDir), 'utf8')
    assert.match(content, /## 用中文回复/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save writes nothing when the user declines user memory', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const result = await memorySaveTool({ scope: 'user', title: '用中文回复' }, makeContext({ projectPath, homeDir, answers: [[DECLINE]] }))

    assert.equal(result.ok, true)
    assert.equal(result.data.ok, false)
    assert.equal(result.data.reason, 'not-approved')
    assert.equal(existsSync(userMemoryPath(homeDir)), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save treats a skipped question as a decline', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const result = await memorySaveTool({ scope: 'user', title: '用中文回复' }, makeContext({ projectPath, homeDir, answers: null }))
    assert.equal(result.data.ok, false)
    assert.equal(existsSync(userMemoryPath(homeDir)), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save does not ask twice for project memory', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const asks = []
    await memorySaveTool({ scope: 'project', title: '一条' }, makeContext({ projectPath, homeDir, asks }))
    // 项目内写入是本次运行范围内的事，不需要额外确认。
    assert.equal(asks.length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save rejects a bad scope, an empty title and secrets', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const context = makeContext({ projectPath, homeDir })
    for (const args of [
      { scope: 'global', title: '一条' },
      { scope: 'project', title: '  ' },
      { scope: 'project', title: '示例', body: '```ts\nconst a = 1\n```' },
      { scope: 'project', title: '在 .env 里', body: 'password=hunter2hunter2' },
    ]) {
      await assert.rejects(() => memorySaveTool(args, context), /INVALID_ARGS|scope|title|code|secret|credential/i)
    }
    // 一项都没通过校验，就不该留下文件。
    assert.equal(existsSync(projectMemoryPath(projectPath)), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory_save keeps an existing memory file untouched when validation fails', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    await mkdir(join(projectPath, '.yworkbench', 'memory'), { recursive: true })
    await writeFile(projectMemoryPath(projectPath), '## 原有条目\n\n原正文\n', 'utf8')

    await assert.rejects(() => memorySaveTool({ scope: 'project', title: '' }, makeContext({ projectPath, homeDir })))
    assert.equal(await readFile(projectMemoryPath(projectPath), 'utf8'), '## 原有条目\n\n原正文\n')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
