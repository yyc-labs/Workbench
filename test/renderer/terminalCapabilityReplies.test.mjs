import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const require = createRequire(import.meta.url)
const { Terminal } = require('@xterm/xterm')
const { buildXtversionReply, installTerminalCapabilityReplies } = loadTsModule('src/core/renderer/lib/terminalCapabilityReplies.ts')

// ── buildXtversionReply ───────────────────────────────────
test('buildXtversionReply uses the exact XTVERSION response bytes', () => {
  assert.equal(buildXtversionReply(), '\x1bP>|Workbench 1.0.1\x1b\\')
})

test('buildXtversionReply honors custom program and version', () => {
  assert.equal(buildXtversionReply('Foo', '9.9'), '\x1bP>|Foo 9.9\x1b\\')
})

// ── installTerminalCapabilityReplies ──────────────────────
function createFakeTerminal() {
  let capturedId = null
  let capturedCallback = null
  let disposed = false
  const term = {
    parser: {
      registerCsiHandler(id, callback) {
        capturedId = id
        capturedCallback = callback
        return {
          dispose() {
            disposed = true
          },
        }
      },
    },
  }
  return {
    term,
    get capturedId() {
      return capturedId
    },
    get capturedCallback() {
      return capturedCallback
    },
    get disposed() {
      return disposed
    },
  }
}

test('registers a CSI handler with prefix > and final q (XTVERSION query)', () => {
  const fake = createFakeTerminal()
  installTerminalCapabilityReplies(fake.term, () => undefined)
  // XTVERSION query is `CSI > q`; `>` is a prefix byte (0x3c..0x3f), not an intermediate.
  // Using registerDcsHandler({ intermediates: '>' }) throws at runtime.
  assert.deepEqual(fake.capturedId, { prefix: '>', final: 'q' })
})

test('handler writes the XTVERSION reply via send and claims the query', () => {
  const fake = createFakeTerminal()
  const sent = []
  installTerminalCapabilityReplies(fake.term, (data) => sent.push(data))

  const claimed = fake.capturedCallback()
  assert.equal(claimed, true, 'handler must return true to claim the query')
  assert.deepEqual(sent, ['\x1bP>|Workbench 1.0.1\x1b\\'])
})

test('disposer stops further replies', () => {
  const fake = createFakeTerminal()
  const sent = []
  const disposable = installTerminalCapabilityReplies(fake.term, (data) => sent.push(data))

  disposable.dispose()
  assert.equal(fake.disposed, true)
  // After disposal the handler itself is inert (xterm removes it); calling the captured
  // callback directly would still reply, which is why we assert the disposer was invoked.
})

test('integrates with a real xterm Terminal without throwing on an invalid identifier', () => {
  // Regression: registerDcsHandler({ intermediates: '>' }) throws at runtime because
  // '>' (0x3e) is not a valid intermediate (must be 0x20..0x2f). A fake parser cannot
  // catch this — only the real xterm parser validates the identifier.
  const term = new Terminal({ allowProposedApi: true })
  const sent = []
  let disposable
  assert.doesNotThrow(() => {
    disposable = installTerminalCapabilityReplies(term, (data) => sent.push(data))
  })
  assert.ok(disposable && typeof disposable.dispose === 'function')
  disposable.dispose()
  term.dispose()
})
