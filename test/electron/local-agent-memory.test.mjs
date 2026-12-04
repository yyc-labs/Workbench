import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildLocalAgentMemorySection } = loadTsModule('src/core/electron/main/local-agent/memory.ts')

async function makeRoots() {
  const root = await mkdtemp(join(tmpdir(), 'agent-memory-'))
  return { root, projectPath: join(root, 'project'), homeDir: join(root, 'home') }
}

async function writeMemory(filePath, content) {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, content, 'utf8')
}

test('memory section reads the project file and the user file from disk', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    await writeMemory(join(projectPath, '.yworkbench', 'memory', 'MEMORY.md'), '## 这个仓库用 pnpm\n原因：有 pnpm-lock.yaml\n')
    await writeMemory(join(homeDir, '.yworkbench', 'agent-memory', 'MEMORY.md'), '## 用中文回复\n偏好中文\n')

    const section = await buildLocalAgentMemorySection(projectPath, homeDir)
    assert.match(section, /- \[project\] 这个仓库用 pnpm/)
    assert.match(section, /- \[user\] 用中文回复/)
    assert.match(section, /project memory index \(1 entry\):/)
    // 正文只留在文件里，不进提示词。
    assert.doesNotMatch(section, /pnpm-lock\.yaml/)
    assert.doesNotMatch(section, /偏好中文/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory section degrades to empty indexes when the files do not exist', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    const section = await buildLocalAgentMemorySection(projectPath, homeDir)
    // 一条都没有也要有段落：模型需要知道该往哪写。
    assert.match(section, /Project memory: /)
    assert.match(section, /project memory index \(0 entries\):\n- \(none\)/)
    assert.match(section, /user memory index \(0 entries\):\n- \(none\)/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('memory section survives an unreadable memory file instead of failing the thread', async () => {
  const { root, projectPath, homeDir } = await makeRoots()
  try {
    // 把该是文件的位置做成目录：读会失败。
    await mkdir(join(projectPath, '.yworkbench', 'memory', 'MEMORY.md'), { recursive: true })
    const section = await buildLocalAgentMemorySection(projectPath, homeDir)
    assert.match(section, /project memory index \(0 entries\)/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
