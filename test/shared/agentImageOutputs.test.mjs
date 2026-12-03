import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { collectSessionImageOutputs } = loadTsModule('src/core/renderer/pages/agent/agentRail.images.ts')

function toolMessage(overrides) {
  return {
    id: Math.random().toString(36),
    role: 'tool',
    content: '',
    at: 1,
    tool: { callId: 'c', name: 'browser_screenshot', source: 'app', status: 'success', ...overrides },
  }
}

test('collects successful screenshot outputs, deduped and newest first', () => {
  const turns = [
    {
      summary: { id: 'run-1' },
      messages: [
        { ...toolMessage({ imagePath: 'C:/a/shot-1.jpg', imageLabel: 'docs', imageWidth: 800, imageHeight: 600, status: 'success' }), at: 10 },
        { id: 'm0', role: 'user', content: 'hi', at: 0 },
      ],
    },
    {
      summary: { id: 'run-2' },
      messages: [
        { ...toolMessage({ imagePath: 'C:/a/shot-2.jpg', imageLabel: 'checkout', imageWidth: 1280, imageHeight: 720, status: 'success' }), at: 20 },
        // 重复路径只保留一次
        { ...toolMessage({ imagePath: 'C:/a/shot-1.jpg', imageLabel: 'docs again', status: 'success' }), at: 30 },
        // 失败截图与 read_image 不算产出
        toolMessage({ imagePath: 'C:/a/failed.jpg', status: 'failed' }),
        toolMessage({ name: 'read_image', imagePath: 'C:/a/project.png', status: 'success' }),
      ],
    },
  ]

  const outputs = collectSessionImageOutputs(turns)
  assert.equal(outputs.length, 2)
  assert.deepEqual(
    outputs.map((item) => item.path),
    ['C:/a/shot-2.jpg', 'C:/a/shot-1.jpg'],
  )
  assert.equal(outputs[0].label, 'checkout')
  assert.equal(outputs[0].width, 1280)
})
