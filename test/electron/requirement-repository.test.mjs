import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createRequirementRepository } = loadTsModule('src/core/electron/main/requirement/requirementRepository.ts')
const rules = loadTsModule('src/core/shared/requirement/requirement.rules.ts')

function makeRequirement(id, overrides = {}) {
  return {
    id,
    projectId: 'p1',
    title: '标题',
    contentMd: '正文内容',
    status: 'todo',
    priority: 'normal',
    tags: [],
    scheduledAt: null,
    source: 'manual',
    dispatch: null,
    createdAt: 1,
    updatedAt: 2,
    links: [],
    excerpt: '正文内容',
    ...overrides,
  }
}

function tempProject() {
  const root = mkdtempSync(join(tmpdir(), 'workbench-requirements-'))
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('ensureStorage creates the directory with a self-contained gitignore', async () => {
  const { root, cleanup } = tempProject()
  try {
    const repository = createRequirementRepository()
    const dirPath = await repository.ensureStorage(root)
    assert.equal(dirPath, rules.projectRequirementsDirPath(root))
    assert.equal(existsSync(dirPath), true)
    assert.equal(readFileSync(join(dirPath, '.gitignore'), 'utf8'), rules.REQUIREMENT_DIR_IGNORE_CONTENT)

    writeFileSync(join(dirPath, '.gitignore'), '# user edited\n', 'utf8')
    await repository.ensureStorage(root)
    assert.equal(readFileSync(join(dirPath, '.gitignore'), 'utf8'), '# user edited\n')
  } finally {
    cleanup()
  }
})

test('list is empty before the directory exists and skips non-requirement files', async () => {
  const { root, cleanup } = tempProject()
  try {
    const repository = createRequirementRepository()
    assert.deepEqual(await repository.list(root), [])

    const dirPath = await repository.ensureStorage(root)
    mkdirSync(join(dirPath, 'nested'), { recursive: true })
    writeFileSync(join(dirPath, 'README.md'), '# 说明\n', 'utf8')
    writeFileSync(join(dirPath, 'draft.txt'), 'not markdown\n', 'utf8')
    writeFileSync(join(dirPath, 'broken.md'), '没有 frontmatter 的笔记\n', 'utf8')
    await repository.save(root, makeRequirement('req-ok'))
    writeFileSync(join(dirPath, 'nested', 'deep.md'), '---\nid: "req-deep"\ntitle: 深层\n---\n正文\n', 'utf8')

    const listed = await repository.list(root)
    assert.deepEqual(
      listed.map((item) => item.id),
      ['req-ok'],
    )
  } finally {
    cleanup()
  }
})

test('save writes atomically and get reads it back', async () => {
  const { root, cleanup } = tempProject()
  try {
    const repository = createRequirementRepository()
    await repository.save(root, makeRequirement('req-round', { status: 'scheduled', tags: ['x'] }))
    const dirPath = repository.dirPath(root)
    assert.equal(existsSync(join(dirPath, 'req-round.md.tmp')), false)

    const loaded = await repository.get(root, 'req-round')
    assert.equal(loaded.title, '标题')
    assert.equal(loaded.status, 'scheduled')
    assert.deepEqual(loaded.tags, ['x'])

    assert.equal(await repository.get(root, 'req-missing'), null)
    assert.equal(await repository.remove(root, 'req-missing'), false)
    assert.equal(await repository.remove(root, 'req-round'), true)
    assert.equal(await repository.get(root, 'req-round'), null)
  } finally {
    cleanup()
  }
})

test('readable CJK ids round-trip on the real filesystem', async () => {
  const { root, cleanup } = tempProject()
  try {
    const repository = createRequirementRepository()
    const id = rules.buildRequirementId('转录页支持导出单条记录：v2', '1a2b3c')
    await repository.save(root, makeRequirement(id, { title: '转录页支持导出单条记录：v2' }))
    assert.equal(existsSync(join(repository.dirPath(root), `${id}.md`)), true)
    const loaded = await repository.get(root, id)
    assert.equal(loaded.id, id)
    assert.deepEqual(
      (await repository.list(root)).map((item) => item.id),
      [id],
    )
  } finally {
    cleanup()
  }
})

test('unsafe ids never reach the filesystem', async () => {
  const { root, cleanup } = tempProject()
  try {
    const repository = createRequirementRepository()
    await repository.ensureStorage(root)
    await assert.rejects(() => repository.get(root, '../outside'), /Unsafe requirement id/)
    await assert.rejects(() => repository.save(root, makeRequirement('..\\escape')), /Unsafe requirement id/)
    assert.equal(existsSync(join(root, 'outside.md')), false)
  } finally {
    cleanup()
  }
})
