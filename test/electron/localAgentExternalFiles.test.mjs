import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { executeFileTool } = loadTsModule('src/core/electron/main/local-agent/tools/file-tools.ts')
const { readImage } = loadTsModule('src/core/electron/main/local-agent/tools/image-tools.ts')
const { resolveFileAccess } = loadTsModule('src/core/electron/main/local-agent/file-access.ts')
const { restoreProjectTextFile } = loadTsModule('src/core/electron/main/local-agent/file-ops.ts')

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

test('system temp directories are recognised and nothing outside them is', () => {
  const { isSystemTempPath } = loadTsModule('src/core/electron/main/local-agent/file-access.ts')
  assert.equal(isSystemTempPath(path.join(os.tmpdir(), 'agent-draft.txt')), true)
  assert.equal(isSystemTempPath('\\\\wsl.localhost\\Ubuntu\\tmp\\agent-draft.txt'), true)
  assert.equal(isSystemTempPath('\\\\wsl$\\Ubuntu\\tmp\\nested\\file.txt'), true)
  assert.equal(isSystemTempPath(path.join(os.homedir(), 'notes.txt')), false)
  assert.equal(isSystemTempPath(path.join(os.tmpdir(), '..', '..', 'Windows', 'System32', 'drivers', 'x.sys')), false)
})

test('temp files can be created, overwritten and deleted without approval', async () => {
  const { project, cleanup } = makeWorkspace()
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-temp-'))
  try {
    const approvals = []
    const ctx = context(project, {
      requestFileWrite: async ({ path: target }) => {
        approvals.push(target)
        return true
      },
    })
    const target = path.join(tempDir, 'draft.txt')
    const created = await executeFileTool('write_file', { path: target, content: 'one\n', mode: 'create' }, ctx)
    assert.equal(created.change.scope, 'absolute')
    const read = await executeFileTool('read_file', { path: target }, ctx)
    const overwritten = await executeFileTool('write_file', { path: target, content: 'two\n', mode: 'overwrite', expectedSha256: read.data.sha256 }, ctx)
    assert.equal(overwritten.ok, true)
    const deleted = await executeFileTool('delete_file', { path: target }, ctx)
    assert.equal(deleted.change.kind, 'delete')
    assert.equal(fs.existsSync(target), false)
    assert.deepEqual(approvals, [], 'temp directory must never trigger a file-write approval')
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
    cleanup()
  }
})

test('delete_file backs up text files, removes empty directories and refuses non-empty ones', async () => {
  const { root, project, cleanup } = makeWorkspace()
  try {
    const target = path.join(root, 'draft.txt')
    fs.writeFileSync(target, 'line1\nline2\n', 'utf8')
    const backups = []
    const deleted = await executeFileTool(
      'delete_file',
      { path: target },
      context(project, {
        prepareWrite: async ({ path: written, scope, backupContent }) => {
          backups.push({ written, scope, backupContent })
          return 3
        },
      }),
    )
    assert.equal(deleted.change.kind, 'delete')
    assert.equal(deleted.change.scope, 'absolute')
    assert.equal(deleted.change.seq, 3)
    assert.equal(deleted.change.beforeSha !== null, true)
    // 行数口径与 read_file 一致：'line1\nline2\n' 是 2 行，不把结尾换行算成第三行。
    assert.equal(deleted.change.removed, 2)
    assert.deepEqual(backups, [{ written: target, scope: 'absolute', backupContent: 'line1\nline2\n' }])
    assert.equal(fs.existsSync(target), false)

    const emptyDir = path.join(root, 'empty')
    fs.mkdirSync(emptyDir)
    const removedDir = await executeFileTool('delete_file', { path: emptyDir }, context(project))
    assert.equal(removedDir.data.kind, 'directory')
    assert.equal(removedDir.change.entryKind, 'directory')
    assert.equal(removedDir.data.undoable, true)
    assert.equal(fs.existsSync(emptyDir), false)

    const fullDir = path.join(project, 'out')
    fs.mkdirSync(fullDir)
    fs.writeFileSync(path.join(fullDir, 'a.txt'), 'x', 'utf8')
    const refused = await attempt(() => executeFileTool('delete_file', { path: 'out' }, context(project)))
    assert.equal(refused.code, 'DIRECTORY_NOT_EMPTY')
  } finally {
    cleanup()
  }
})

test('delete_file refuses binary-looking .git internals and excluded paths', async () => {
  const { project, cleanup } = makeWorkspace()
  try {
    fs.mkdirSync(path.join(project, '.git', 'objects', 'ab'), { recursive: true })
    fs.writeFileSync(path.join(project, '.git', 'objects', 'ab', 'cdef'), 'x', 'utf8')
    const denied = await attempt(() => executeFileTool('delete_file', { path: '.git/objects/ab/cdef' }, context(project)))
    assert.equal(denied.code, 'PATH_DENIED')

    fs.writeFileSync(path.join(project, 'secret.env'), 'x', 'utf8')
    const excluded = await attempt(() => executeFileTool('delete_file', { path: 'secret.env' }, context(project, { exclusions: { directories: [], files: ['secret.env'] } })))
    assert.equal(excluded.code, 'PATH_DENIED')
  } finally {
    cleanup()
  }
})

test('delete_file removes a project-relative text file and records it as undoable', async () => {
  const { project, cleanup } = makeWorkspace()
  try {
    fs.writeFileSync(path.join(project, 'note.md'), 'a\nb\n', 'utf8')
    const backups = []
    const deleted = await executeFileTool(
      'delete_file',
      { path: 'note.md' },
      context(project, {
        prepareWrite: async ({ path: written, scope, backupContent }) => {
          backups.push({ written, scope, backupContent })
          return 5
        },
      }),
    )
    assert.equal(deleted.change.kind, 'delete')
    assert.equal(deleted.change.scope, 'project')
    assert.equal(deleted.change.entryKind, 'file')
    assert.equal(deleted.change.beforeSha !== null, true)
    assert.equal(deleted.data.undoable, true)
    assert.deepEqual(backups, [{ written: 'note.md', scope: 'project', backupContent: 'a\nb\n' }])
    assert.equal(fs.existsSync(path.join(project, 'note.md')), false)
  } finally {
    cleanup()
  }
})

test('deleting a binary file needs approval and is irreversible', async () => {
  const { project, cleanup } = makeWorkspace()
  try {
    const target = path.join(project, 'asset.bin')
    fs.writeFileSync(target, Buffer.from([1, 0, 2]))
    const refused = await attempt(() => executeFileTool('delete_file', { path: 'asset.bin' }, context(project)))
    assert.equal(refused.code, 'PATH_DENIED')

    const approvals = []
    const deleted = await executeFileTool(
      'delete_file',
      { path: 'asset.bin' },
      context(project, {
        requestFileWrite: async (input) => {
          approvals.push(input)
          return true
        },
      }),
    )
    assert.deepEqual(approvals, [{ path: target, operation: 'delete', permanent: true }])
    assert.equal(deleted.data.undoable, false)
    assert.match(deleted.summary, /binary/)
    assert.equal(fs.existsSync(target), false)
  } finally {
    cleanup()
  }
})

test('deleting a symbolic link removes the link and keeps the target', async (t) => {
  const { project, cleanup } = makeWorkspace()
  try {
    const target = path.join(project, 'target.txt')
    fs.writeFileSync(target, 'keep', 'utf8')
    const link = path.join(project, 'link.txt')
    try {
      fs.symlinkSync(target, link, 'file')
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        t.skip('symbolic links are not permitted in this environment')
        return
      }
      throw error
    }
    const deleted = await executeFileTool('delete_file', { path: 'link.txt' }, context(project))
    assert.equal(deleted.change.entryKind, 'link')
    assert.equal(deleted.data.undoable, false)
    assert.equal(fs.existsSync(link), false)
    assert.equal(fs.readFileSync(target, 'utf8'), 'keep')
  } finally {
    cleanup()
  }
})

test('deleting a directory junction removes the junction and keeps the target', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('directory junctions are Windows-only')
    return
  }
  const { project, cleanup } = makeWorkspace()
  try {
    const targetDir = path.join(project, 'real-dir')
    fs.mkdirSync(targetDir)
    fs.writeFileSync(path.join(targetDir, 'keep.txt'), 'keep', 'utf8')
    const junction = path.join(project, 'junc')
    try {
      fs.symlinkSync(targetDir, junction, 'junction')
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        t.skip('directory junctions are not permitted in this environment')
        return
      }
      throw error
    }
    const deleted = await executeFileTool('delete_file', { path: 'junc' }, context(project))
    assert.equal(deleted.change.entryKind, 'link')
    assert.equal(deleted.data.undoable, false)
    assert.equal(fs.existsSync(junction), false)
    assert.equal(fs.readFileSync(path.join(targetDir, 'keep.txt'), 'utf8'), 'keep')
  } finally {
    cleanup()
  }
})

test('deleting a dangling symbolic link works', async (t) => {
  const { project, cleanup } = makeWorkspace()
  try {
    const link = path.join(project, 'broken.txt')
    try {
      fs.symlinkSync(path.join(project, 'missing.txt'), link, 'file')
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        t.skip('symbolic links are not permitted in this environment')
        return
      }
      throw error
    }
    const deleted = await executeFileTool('delete_file', { path: 'broken.txt' }, context(project))
    assert.equal(deleted.change.entryKind, 'link')
    assert.equal(fs.existsSync(link), false)
  } finally {
    cleanup()
  }
})

test('approved writes and deletes outside the allowed scopes actually succeed', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('uses the writable C:\\Users\\Public location')
    return
  }
  const publicDir = path.join(path.parse(os.homedir()).root, 'Users', 'Public')
  if (!fs.existsSync(publicDir)) {
    t.skip('C:\\Users\\Public is missing')
    return
  }
  const { project, cleanup } = makeWorkspace()
  const external = path.join(publicDir, `agent-approval-${Date.now()}.txt`)
  try {
    const approvals = []
    const ctx = context(project, {
      requestFileWrite: async (input) => {
        approvals.push(input)
        return true
      },
    })
    try {
      await executeFileTool('write_file', { path: external, content: 'a\n', mode: 'create' }, ctx)
    } catch (error) {
      if (error.code === 'EPERM' || error.code === 'EACCES') {
        t.skip('C:\\Users\\Public is not writable in this environment')
        return
      }
      throw error
    }
    assert.deepEqual(approvals, [{ path: external }])
    const deleted = await executeFileTool('delete_file', { path: external }, ctx)
    assert.equal(deleted.change.scope, 'absolute')
    assert.equal(deleted.data.undoable, true)
    assert.deepEqual(approvals, [{ path: external }, { path: external, operation: 'delete' }])
    assert.equal(fs.existsSync(external), false)
  } finally {
    fs.rmSync(external, { force: true })
    cleanup()
  }
})

test('attached files stay read/write reachable but deleting them needs approval', async () => {
  const { project, cleanup } = makeWorkspace()
  try {
    // 主目录之外、系统临时目录之外的候选路径（不落盘，只验证访问判定）。
    const external = path.join(path.dirname(os.homedir()), `agent-attach-${Date.now()}.txt`)
    const input = { projectPath: project, attachmentPaths: [external] }
    assert.equal((await resolveFileAccess(external, 'read', input)).kind, 'allow')
    assert.equal((await resolveFileAccess(external, 'write', input)).kind, 'allow')
    assert.equal((await resolveFileAccess(external, 'delete', input, { followFinalSymlink: false })).kind, 'approval')
  } finally {
    cleanup()
  }
})

test('restoring a deleted file ignores the binary-extension guard', async () => {
  const { project, cleanup } = makeWorkspace()
  try {
    await restoreProjectTextFile(project, 'fixture.bin', 'text-body')
    assert.equal(fs.readFileSync(path.join(project, 'fixture.bin'), 'utf8'), 'text-body')
  } finally {
    cleanup()
  }
})
