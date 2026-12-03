import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { inspectImageHeader, imageFormatFromPath } = loadTsModule('src/core/electron/main/local-agent/image-format.ts')

function pngHeader(width, height) {
  const buffer = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

function jpegHeader(width, height) {
  const buffer = Buffer.alloc(2 + 2 + 17)
  buffer[0] = 0xff
  buffer[1] = 0xd8
  buffer[2] = 0xff
  buffer[3] = 0xc0
  buffer.writeUInt16BE(17, 4)
  buffer[6] = 8
  buffer.writeUInt16BE(height, 7)
  buffer.writeUInt16BE(width, 9)
  buffer[11] = 3
  return buffer
}

test('reads PNG IHDR dimensions', () => {
  assert.deepEqual(inspectImageHeader(pngHeader(640, 480)), { format: 'png', width: 640, height: 480 })
})

test('walks JPEG segments to the SOF marker', () => {
  const buffer = jpegHeader(1920, 1080)
  assert.deepEqual(inspectImageHeader(buffer), { format: 'jpeg', width: 1920, height: 1080 })
})

test('rejects unknown or truncated content', () => {
  assert.equal(inspectImageHeader(Buffer.from('not an image')), null)
  assert.equal(inspectImageHeader(pngHeader(0, 100)), null)
  assert.equal(inspectImageHeader(jpegHeader(100, 0)), null)
})

test('only png and jpeg extensions map to formats', () => {
  assert.equal(imageFormatFromPath('C:/a/logo.PNG'), 'png')
  assert.equal(imageFormatFromPath('C:/a/photo.jpeg'), 'jpeg')
  assert.equal(imageFormatFromPath('C:/a/photo.JPG'), 'jpeg')
  assert.equal(imageFormatFromPath('C:/a/vector.svg'), null)
  assert.equal(imageFormatFromPath('C:/a/anim.webp'), null)
})
