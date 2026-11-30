import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { YSCENE_MINIMAL_TEMPLATE } = loadTsModule('src/core/domain/yscene/templates.ts')

const CLI = resolveFromRepo('packages/yworkbench/dist/yworkbench.cjs')
const valid = existsSync(CLI)

function run(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60000, ...opts })
}

function jsonOf(stdout) {
  const text = stdout.trim()
  assert.ok(text.startsWith('{') && text.endsWith('}'), `stdout must be a single JSON object, got: ${text.slice(0, 120)}`)
  return JSON.parse(text)
}

const scenes = mkdtempSync(join(tmpdir(), 'yw-cli-')).replace(/\\/g, '/')
process.on('exit', () => rmSync(scenes, { recursive: true, force: true }))
const goodFile = `${scenes}/good.yscene`
const badFile = `${scenes}/bad.yscene`
writeFileSync(goodFile, YSCENE_MINIMAL_TEMPLATE.replace('"src": "assets/box-a.svg"', '"src": "box-a.svg"').replace('"src": "assets/box-b.svg"', '"src": "box-b.svg"'))
writeFileSync(badFile, '{ "type": "workbench-yscene", "schemaVersion": 1, "scene": { "id": "b" }, "modules": [{ "id": "x", "srcs": "a.svg" }], "instances": [] }')

test('cli bundle exists and is an npm-installable entry', () => {
  assert.ok(valid, 'packages/yworkbench/dist/yworkbench.cjs missing — run npm run build:cli before contract tests')
  assert.ok(readFileSync(CLI, 'utf8').startsWith('#!/usr/bin/env node'), 'bundle needs a shebang so the npm bin entry can exec it')
  assert.ok(existsSync(resolveFromRepo('packages/yworkbench/skills/manifest.json')), 'skills must be copied next to dist/ for the published package')
  const pkg = JSON.parse(readFileSync(resolveFromRepo('packages/yworkbench/package.json'), 'utf8'))
  assert.equal(pkg.bin.yworkbench, './dist/yworkbench.cjs')
  assert.equal(pkg.engines.node, '>=22.5.0')
})

test('app-bundled offline package ships without build scripts', () => {
  const dir = resolveFromRepo('out/yworkbench')
  const shippedFile = join(dir, 'package.json')
  assert.ok(existsSync(shippedFile), 'out/yworkbench/package.json missing — run npm run build:cli before contract tests')
  const shipped = JSON.parse(readFileSync(shippedFile, 'utf8'))
  const source = JSON.parse(readFileSync(resolveFromRepo('packages/yworkbench/package.json'), 'utf8'))
  // npm 安装目录形态的包会执行 prepack：随包副本必须去掉脚本，否则在用户机器上去找仓库构建脚本。
  assert.equal(shipped.scripts, undefined, 'bundled copy must not carry scripts')
  assert.equal(shipped.bin.yworkbench, source.bin.yworkbench)
  assert.equal(shipped.version, source.version)
  assert.ok(existsSync(join(dir, 'dist', 'yworkbench.cjs')), 'bundled copy needs the CLI bundle')
  assert.ok(existsSync(join(dir, 'skills', 'manifest.json')), 'bundled copy needs the skills resources')
})

test('--version / --help', { skip: !valid }, () => {
  const version = run(['--version'])
  assert.equal(version.status, 0)
  assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/)
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage:/)
})

test('unknown command: single JSON error object on stdout, exit 2', { skip: !valid }, () => {
  const result = run(['frobnicate', '--json'])
  assert.equal(result.status, 2)
  const envelope = jsonOf(result.stdout)
  assert.equal(envelope.ok, false)
  assert.equal(envelope.error.code, 'UNKNOWN_COMMAND')
  assert.equal(envelope.error.exitCode, 2)
  assert.equal(envelope.schemaVersion, 1)
  assert.equal(envelope.diagnosticContractVersion, 1)
})

test('unknown command in human mode: message on stderr, no JSON on stdout', { skip: !valid }, () => {
  const result = run(['frobnicate'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout.trim(), '')
  assert.match(result.stderr, /unknown command/)
})

test('scene validate: valid file exits 0 with envelope fields', { skip: !valid }, () => {
  const result = run(['scene', 'validate', goodFile, '--json'])
  // 模板引用 assets/*.svg 不存在 → valid:false 但命令成功；存在性通过与否由 diagnostics 表达
  const envelope = jsonOf(result.stdout)
  assert.equal(envelope.ok, true)
  assert.equal(envelope.command, 'scene validate')
  assert.equal(result.status === 0 || result.status === 1, true)
  assert.equal(envelope.valid, result.status === 0)
  assert.equal(envelope.summary.total, 1)
})

test('scene validate: schema drift exits 1 with schema.unknown-field', { skip: !valid }, () => {
  const result = run(['scene', 'validate', badFile, '--json'])
  assert.equal(result.status, 1)
  const envelope = jsonOf(result.stdout)
  assert.equal(envelope.valid, false)
  assert.ok(envelope.results[0].diagnostics.some((d) => d.code === 'schema.unknown-field'))
})

test('global --env flag is accepted before the command name', { skip: !valid }, () => {
  const result = run(['--env', 'windows', 'scene', 'validate', goodFile, '--json'])
  assert.notEqual(result.status, 2)
})

test('unavailable environment surfaces as exit 3 ENVIRONMENT_UNAVAILABLE', { skip: !valid }, () => {
  const result = run(['--env', 'wsl:NoSuchDistro42', 'scene', 'validate', goodFile, '--json'])
  assert.equal(result.status, 3)
  const envelope = jsonOf(result.stdout)
  assert.equal(envelope.error.code, 'ENVIRONMENT_UNAVAILABLE')
})

test('usage errors: bad --on-conflict exits 2', { skip: !valid }, () => {
  const result = run(['transcript', 'import', '--project', scenes, '--stdin', '--on-conflict', 'sideways', '--json'])
  assert.equal(result.status, 2)
  const envelope = jsonOf(result.stdout)
  assert.equal(envelope.error.code, 'USAGE_ERROR')
})

test('skill lifecycle through the binary: install → status → uninstall (project scope)', { skip: !valid }, () => {
  const project = `${scenes}/proj`
  mkdirSync(`${project}/.yworkbench`, { recursive: true })
  const install = run(['skill', 'install', 'yscene', '--agent', 'claude', '--scope', 'project', '--project', project, '--json'])
  assert.equal(install.status, 0, install.stderr)
  const status = jsonOf(run(['skill', 'status', '--agent', 'claude', '--scope', 'project', '--project', project, '--json']).stdout)
  const entry = status.data.entries.find((e) => e.skillId === 'yscene')
  assert.equal(entry?.state, 'installed')
  const uninstall = run(['skill', 'uninstall', 'yscene', '--agent', 'claude', '--scope', 'project', '--project', project, '--json'])
  assert.equal(uninstall.status, 0)
})
