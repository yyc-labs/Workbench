import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { isAllowedDownloadUrl } = loadTsModule('src/core/electron/main/browser-panel/browser-panel-service.ts')

test('allows http(s) direct download urls', () => {
  assert.equal(isAllowedDownloadUrl('https://chatgpt.com/backend-api/estuary/content?id=1'), true)
  assert.equal(isAllowedDownloadUrl('http://127.0.0.1:8080/file.webp'), true)
})

test('allows blob urls created by http(s) pages', () => {
  assert.equal(isAllowedDownloadUrl('blob:https://chatgpt.com/6b2490bc-83d4-83ee-a727-040062cdb442'), true)
  assert.equal(isAllowedDownloadUrl('blob:http://127.0.0.1:8080/6b2490bc'), true)
})

test('rejects other schemes and blob urls with non-http(s) inner origins', () => {
  assert.equal(isAllowedDownloadUrl('file:///C:/Windows/win.ini'), false)
  assert.equal(isAllowedDownloadUrl('javascript:alert(1)'), false)
  assert.equal(isAllowedDownloadUrl('blob:null/6b2490bc'), false)
  assert.equal(isAllowedDownloadUrl('blob:file:///C:/secret.txt'), false)
  assert.equal(isAllowedDownloadUrl(''), false)
})
