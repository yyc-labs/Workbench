import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { ensureBrowserAgentProfile, readNativeSessionRestore } = loadTsModule('src/core/electron/main/browser-agent/edge-runtime.ts')

async function writePreferences(root, value, fileName = path.join('Default', 'Preferences')) {
  const target = path.join(root, fileName)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, JSON.stringify(value), 'utf8')
}

test('native session restore is detected from the profile preferences', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-profile-'))
  try {
    await ensureBrowserAgentProfile(root)
    assert.equal(await readNativeSessionRestore(root), false)

    await writePreferences(root, { session: { restore_on_startup: 1 } })
    assert.equal(await readNativeSessionRestore(root), true)

    await writePreferences(root, { session: { restore_on_startup: 5 } })
    assert.equal(await readNativeSessionRestore(root), false)

    // 旧布局：Preferences 直接放在 profile 根目录。
    await fs.rm(path.join(root, 'Default'), { recursive: true, force: true })
    await writePreferences(root, { session: { restore_on_startup: 1 } }, 'Preferences')
    assert.equal(await readNativeSessionRestore(root), true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('ensureBrowserAgentProfile does not rewrite user preferences', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-profile-'))
  try {
    await writePreferences(root, { session: { restore_on_startup: 1 }, keep_me: 'yes' })
    await ensureBrowserAgentProfile(root)
    const preferences = JSON.parse(await fs.readFile(path.join(root, 'Default', 'Preferences'), 'utf8'))
    assert.equal(preferences.session.restore_on_startup, 1)
    assert.equal(preferences.keep_me, 'yes')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
