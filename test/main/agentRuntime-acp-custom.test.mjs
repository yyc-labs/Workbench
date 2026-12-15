import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildCustomAcpDescriptors, expandHomePath } = loadTsModule('src/core/electron/main/agent-runtime/adapters/acp-custom.ts')

test('expands home paths only at the start of the command', () => {
  assert.equal(expandHomePath('~/bin/agent'), join(homedir(), 'bin/agent'))
  assert.equal(expandHomePath('~\\bin\\agent'), join(homedir(), 'bin\\agent'))
  assert.equal(expandHomePath('~'), homedir())
  assert.equal(expandHomePath('agent'), 'agent')
  assert.equal(expandHomePath('C:\\tools\\agent.exe'), 'C:\\tools\\agent.exe')
  assert.equal(expandHomePath('/usr/local/bin/agent'), '/usr/local/bin/agent')
})

test('builds ACP descriptors from custom config and skips disabled or incomplete entries', () => {
  const descriptors = buildCustomAcpDescriptors([
    { id: 'foo', label: 'Foo', command: '~/bin/foo', args: ['--acp'], env: { FOO: '1' }, defaultModeId: 'auto' },
    { id: 'bar', label: 'Bar', command: 'bar', enableV2: true },
    { id: 'off', label: 'Off', command: 'off', disabled: true },
    { id: 'blank', label: 'Blank', command: '   ' },
  ])

  assert.equal(descriptors.length, 2)
  assert.deepEqual(descriptors[0], {
    agentId: 'foo',
    label: 'Foo',
    protocol: 'acp',
    command: join(homedir(), 'bin/foo'),
    args: ['--acp'],
    env: { FOO: '1' },
    defaultModeId: 'auto',
  })
  assert.deepEqual(descriptors[1], { agentId: 'bar', label: 'Bar', protocol: 'acp', command: 'bar', enableV2: true })
})
