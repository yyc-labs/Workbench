import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CLI_EXIT, CLI_ERROR_CODES } = await loadTsModule('src/core/shared/yworkbenchContract.ts')

// §7.2 退出码矩阵：130（SIGINT）是契约的一部分；进程级触发依赖终端信号，Windows 下无法可靠注入，钉常量映射。
test('CLI exit codes match the frozen contract (0/1/2/3/130)', () => {
  assert.equal(CLI_EXIT.ok, 0)
  assert.equal(CLI_EXIT.business, 1)
  assert.equal(CLI_EXIT.usage, 2)
  assert.equal(CLI_EXIT.environment, 3)
  assert.equal(CLI_EXIT.interrupted, 130)
})

test('exit code table has no gaps for mapped error classes', () => {
  assert.equal(typeof CLI_EXIT.interrupted, 'number')
  assert.ok(CLI_ERROR_CODES.environmentUnavailable)
  assert.ok(CLI_ERROR_CODES.stateRejected)
})
