import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { executeFileTool } = loadTsModule('src/core/electron/main/local-agent/tools/file-tools.ts')
const { readImage } = loadTsModule('src/core/electron/main/local-agent/tools/image-tools.ts')

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const MAX_WRITE = 1024 * 1024

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.homedir(), 'agent-ext-'))
  const project = path.join(root, 'proj')
  fs.mkdirSync(project)
  return {
    root,
    project,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}

function context(project, overrides = {}) {
  return {
    projectPath: project,
    maxFileWriteBytes: MAX_WRITE,
    exclusions: { directories: [], files: [] },
    locale: 'en-US',
    ...overrides,
  }
}

async function attempt(fn) {
  try {
    return await fn()
  } catch (error) {
    return { ok: false, code: error.code, data: error.data }
  }
}

test('absolute read and overwrite: backup is written before the file changes', async () => {
  const { root, project, cleanup } = makeWorkspace()
  try {
    const external = path.join(root, 'notes.txt')
    fs.writeFileSync(external, 'old\n', 'utf8')
    const read = await executeFileTool('read_file', { path: external }, context(project))
    assert.equal(read.data.content, 'old\n')

    const events = []
    const result = await executeFileTool(
      'write_file',
      { path: external, content: 'new\n', mode: 'overwrite', expectedSha256: read.data.sha256 },
      context(project, {
        prepareWrite: async ({ path: target, scope, backupContent }) => {
          events.push('prepare')
          assert.equal(target, external)
          assert.equal(scope, 'absolute')
          assert.equal(backupContent, 'old\n')
          assert.equal(fs.readFileSync(external, 'utf8'), 'old\n', 'backup must happen before the write')
          return 7
        },
      }),
    )
    assert.equal(events.length, 1)
    assert.equal(result.change.seq, 7)
    assert.equal(result.change.scope, 'absolute')
    assert.equal(fs.readFileSync(external, 'utf8'), 'new\n')
  } finally {
    cleanup()
  }
})

test('absolute create works and binary paths are refused', async () => {
  const { root, project, cleanup } = makeWorkspace()
  try {
    const created = await executeFileTool('write_file', { path: path.join(root, 'note.md'), content: '# hi', mode: 'create' }, context(project))
    assert.equal(created.change.kind, 'create')
    assert.equal(created.change.scope, 'absolute')
    assert.equal(created.change.seq, 0)

    const refused = await attempt(() => executeFileTool('write_file', { path: path.join(root, 'logo.png'), content: 'x', mode: 'create' }, context(project)))
    assert.equal(refused.code, 'UNSUPPORTED_FILE')
  } finally {
    cleanup()
  }
})

test('absolute directory listing returns entries relative to that directory', async () => {
  const { root, project, cleanup } = makeWorkspace()
  try {
    fs.mkdirSync(path.join(root, 'docs'))
    fs.writeFileSync(path.join(root, 'docs', 'a.md'), 'x', 'utf8')
    const listed = await executeFileTool('list_files', { path: path.join(root, 'docs') }, context(project))
    assert.deepEqual(listed.data.entries, ['a.md'])
  } finally {
    cleanup()
  }
})

test('agent storage is readable but never writable', async () => {
  const { root, project, cleanup } = makeWorkspace()
  try {
    const storage = path.join(root, 'storage')
    fs.mkdirSync(storage)
    fs.writeFileSync(path.join(storage, 'seen.txt'), 'log', 'utf8')
    const overrides = { localAgentStorageDir: storage }

    const read = await executeFileTool('read_file', { path: path.join(storage, 'seen.txt') }, context(project, overrides))
    assert.equal(read.data.content, 'log')

    const denied = await attempt(() => executeFileTool('write_file', { path: path.join(storage, 'seen.txt'), content: 'x', mode: 'create' }, context(project, overrides)))
    assert.equal(denied.code, 'PATH_DENIED')
  } finally {
    cleanup()
  }
})

test('read_image accepts absolute images inside the home directory', async () => {
  const { root, project, cleanup } = makeWorkspace()
  try {
    const imagePath = path.join(root, 'shot.png')
    fs.writeFileSync(imagePath, ONE_PIXEL_PNG)
    const calls = []
    const result = await readImage(
      project,
      { path: imagePath },
      {
        readableAbsolutePaths: [],
        callAppTool: async (name, args) => {
          calls.push({ name, args })
          return { ok: true, summary: 'ok', data: { dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png', bytes: 1, width: 1, height: 1 } }
        },
        imageAccess: {
          injectedHashes: new Set(),
          usedCount: 0,
          usedBytes: 0,
          screenshotCount: 0,
          screenshotBytes: 0,
          supportsVision: true,
          save: async () => path.join(root, 'saved.png'),
        },
      },
    )
    assert.equal(result.ok, true)
    assert.equal(calls[0].name, 'app_read_image')
    assert.equal(calls[0].args.path, imagePath)
  } finally {
    cleanup()
  }
})

test('.git writes are limited to hooks, info, config and description', async () => {
  const { project, cleanup } = makeWorkspace()
  try {
    const ctx = context(project)
    const hook = await executeFileTool('write_file', { path: '.git/hooks/pre-commit', content: '#!/bin/sh\n', mode: 'create' }, ctx)
    assert.equal(hook.change.scope, 'project')
    const config = await executeFileTool('write_file', { path: '.git/config', content: '[core]\n', mode: 'create' }, ctx)
    assert.equal(config.ok, true)

    const objects = await attempt(() => executeFileTool('write_file', { path: '.git/objects/ab/cdef', content: 'x', mode: 'create' }, ctx))
    assert.equal(objects.code, 'PATH_DENIED')
    const refs = await attempt(() => executeFileTool('write_file', { path: '.git/refs/heads/main', content: 'x', mode: 'create' }, ctx))
    assert.equal(refs.code, 'PATH_DENIED')
  } finally {
    cleanup()
  }
})
