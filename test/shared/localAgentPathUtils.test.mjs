import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeAgentRelativePath } = loadTsModule('src/core/electron/main/local-agent/path-utils.ts')

test('missing path reports path is required instead of a type error', () => {
  assert.throws(
    () => normalizeAgentRelativePath(undefined),
    (error) => error.code === 'INVALID_ARGS' && error.message === 'path is required' && error.data?.missing?.[0] === 'path',
  )
  assert.throws(
    () => normalizeAgentRelativePath({}),
    (error) => error.code === 'INVALID_ARGS' && error.message === 'path must be a string',
  )
})
