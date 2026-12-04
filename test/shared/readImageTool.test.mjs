import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { readImage, MAX_IMAGES_PER_RUN } = loadTsModule('src/core/electron/main/local-agent/tools/image-tools.ts')

function pngHeader(width = 8, height = 6) {
  const buffer = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

function jpegHeader(width = 8, height = 6) {
  const buffer = Buffer.alloc(21)
  buffer[0] = 0xff
  buffer[1] = 0xd8
  buffer[2] = 0xff
  buffer[3] = 0xc0
  buffer.writeUInt16BE(17, 4)
  buffer[6] = 8
  buffer.writeUInt16BE(height, 7)
  buffer.writeUInt16BE(width, 9)
  return buffer
}

async function makeProject() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-image-tool-'))
  await fs.writeFile(path.join(root, 'logo.png'), pngHeader())
  return root
}

function makeAccess(overrides = {}) {
  const saved = []
  const access = {
    injectedHashes: new Set(),
    usedCount: 0,
    usedBytes: 0,
    supportsVision: true,
    save: async (input) => {
      saved.push(input)
      return `C:/thread/attachments/${input.id}.png`
    },
    ...overrides,
  }
  return { access, saved }
}

function makeContext(access, overrides = {}) {
  return {
    readableAbsolutePaths: [],
    callAppTool: async () => ({ ok: true, summary: '', data: { dataUrl: 'data:image/png;base64,AAAA', mimeType: 'image/png', bytes: 1_000, width: 8, height: 6 } }),
    imageAccess: access,
    ...overrides,
  }
}

test('reads a project image, saves it and returns a path-only image reference', async () => {
  const root = await makeProject()
  try {
    const { access, saved } = makeAccess()
    const result = await readImage(root, { path: 'logo.png' }, makeContext(access))
    assert.equal(result.ok, true)
    assert.equal(result.image.label, 'logo.png')
    assert.equal(result.image.mimeType, 'image/png')
    assert.equal(saved.length, 1)
    assert.equal(access.usedCount, 1)
    assert.equal(access.usedBytes, 1_000)
    assert.equal(access.injectedHashes.size, 1)
    assert.ok(!JSON.stringify(result.data).includes('base64'), 'tool result must not carry image bytes')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('duplicate reads are deduplicated without consuming budget', async () => {
  const root = await makeProject()
  try {
    const { access, saved } = makeAccess()
    const context = makeContext(access)
    await readImage(root, { path: 'logo.png' }, context)
    const again = await readImage(root, { path: 'logo.png' }, context)
    assert.equal(again.data.duplicate, true)
    assert.equal(saved.length, 1)
    assert.equal(access.usedCount, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('enforces the per-run image budget', async () => {
  const root = await makeProject()
  try {
    const { access } = makeAccess({ usedCount: MAX_IMAGES_PER_RUN })
    await assert.rejects(
      () => readImage(root, { path: 'logo.png' }, makeContext(access)),
      (error) => {
        assert.equal(error.code, 'REJECTED')
        return true
      },
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('honors the runtime image budget getter', async () => {
  const root = await makeProject()
  try {
    const blocked = makeAccess({ usedCount: 2, getMaxImagesPerRun: () => 2 })
    await assert.rejects(
      () => readImage(root, { path: 'logo.png' }, makeContext(blocked.access)),
      (error) => {
        assert.equal(error.code, 'REJECTED')
        return true
      },
    )
    const allowed = makeAccess({ usedCount: 2, getMaxImagesPerRun: () => 3 })
    const result = await readImage(root, { path: 'logo.png' }, makeContext(allowed.access))
    assert.equal(result.ok, true)
    assert.equal(allowed.access.usedCount, 3)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('models without vision are rejected even if the tool is called', async () => {
  const root = await makeProject()
  try {
    const { access } = makeAccess({ supportsVision: false })
    await assert.rejects(
      () => readImage(root, { path: 'logo.png' }, makeContext(access)),
      (error) => {
        assert.equal(error.code, 'REJECTED')
        assert.match(error.message, /vision/i)
        return true
      },
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('absolute paths outside project, home and temp need the attachment allowlist', async () => {
  const root = await makeProject()
  try {
    const outside = path.join(path.dirname(os.homedir()), 'agent-image-outside', 'logo.png')
    const { access } = makeAccess()
    await assert.rejects(
      () => readImage(root, { path: outside }, makeContext(access)),
      (error) => {
        assert.equal(error.code, 'PATH_DENIED')
        return true
      },
    )
    const absolute = path.join(root, 'logo.png')
    // 系统临时目录与项目/主目录同一套免审批范围，不需要附件白名单。
    const tempAllowed = await readImage(root, { path: absolute }, makeContext(makeAccess().access))
    assert.equal(tempAllowed.ok, true)
    const allowed = await readImage(root, { path: absolute }, makeContext(makeAccess().access, { readableAbsolutePaths: [absolute] }))
    assert.equal(allowed.ok, true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('extension/content mismatch and unsupported formats are rejected', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-image-tool-'))
  try {
    await fs.writeFile(path.join(root, 'fake.png'), jpegHeader())
    await fs.writeFile(path.join(root, 'vector.svg'), '<svg></svg>')
    const { access } = makeAccess()
    const context = makeContext(access)
    await assert.rejects(
      () => readImage(root, { path: 'fake.png' }, context),
      (error) => {
        assert.equal(error.code, 'UNSUPPORTED_FILE')
        return true
      },
    )
    await assert.rejects(
      () => readImage(root, { path: 'vector.svg' }, context),
      (error) => {
        assert.equal(error.code, 'UNSUPPORTED_FILE')
        return true
      },
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
test('symlink escaping the project root is rejected', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-image-tool-'))
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-image-outside-'))
  try {
    await fs.writeFile(path.join(outside, 'secret.png'), pngHeader())
    try {
      await fs.symlink(path.join(outside, 'secret.png'), path.join(root, 'link.png'), 'file')
    } catch {
      t.skip('symlink creation is not permitted in this environment')
      return
    }
    const { access } = makeAccess()
    await assert.rejects(
      () => readImage(root, { path: 'link.png' }, makeContext(access)),
      (error) => {
        assert.equal(error.code, 'PATH_DENIED')
        return true
      },
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { recursive: true, force: true })
  }
})
