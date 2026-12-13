import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { TERMINAL_TERM_NAME, TERM_PROGRAM_NAME, TERM_VERSION, TERMINAL_ENV, buildTerminalEnv, buildTerminalEnvPrefix } = loadTsModule('src/core/shared/terminalCapabilities.ts')

// ── constants ─────────────────────────────────────────────
test('terminal capability constants declare 256 color + truecolor', () => {
  assert.equal(TERMINAL_TERM_NAME, 'xterm-256color')
  assert.equal(TERM_PROGRAM_NAME, 'Workbench')
  assert.equal(TERM_VERSION, '1.0.1')
  assert.deepEqual(TERMINAL_ENV, {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'Workbench',
    FORCE_HYPERLINK: '1',
  })
})

// ── buildTerminalEnv ──────────────────────────────────────
test('buildTerminalEnv returns terminal env when no base', () => {
  assert.deepEqual(buildTerminalEnv(), { ...TERMINAL_ENV })
})

test('buildTerminalEnv keeps base keys but overrides terminal variables', () => {
  const result = buildTerminalEnv({
    KEEP: 'value',
    TERM: 'dumb',
    COLORTERM: '16color',
    TERM_PROGRAM: 'other',
  })
  assert.equal(result.KEEP, 'value')
  assert.equal(result.TERM, 'xterm-256color')
  assert.equal(result.COLORTERM, 'truecolor')
  assert.equal(result.TERM_PROGRAM, 'Workbench')
  assert.equal(result.FORCE_HYPERLINK, '1')
})

// ── buildTerminalEnvPrefix ────────────────────────────────
test('buildTerminalEnvPrefix builds an export chain with trailing separator', () => {
  assert.equal(buildTerminalEnvPrefix(), "export TERM='xterm-256color' && export COLORTERM='truecolor' && export TERM_PROGRAM='Workbench' && export FORCE_HYPERLINK='1' && ")
})

test('buildTerminalEnvPrefix escapes single quotes per shell rules', () => {
  assert.equal(buildTerminalEnvPrefix({ API: "it's", TERM: 'xterm-256color' }), "export API='it'\\''s' && export TERM='xterm-256color' && ")
})
