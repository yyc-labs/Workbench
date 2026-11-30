import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { runInstallTransaction, runUninstall, runCleanup, recoverStaleInstallJournals, compareInstalledFiles, readLedger, writeLedger, buildSkillFilePlan, hashContent, stagingDirOf } = loadTsModule('src/core/application/skill/skill-store.ts')
const { createWindowsEnvironment } = loadTsModule('src/core/infrastructure/environment/windows.ts')
const fs = createWindowsEnvironment().fs

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'yw-store-')).replace(/\\/g, '/')
  testCtx.push(dir)
  return dir
}
const testCtx = []
process.on('exit', () => testCtx.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function plan(rel, content) {
  return { rel, content, sha256: hashContent(content), bytes: Buffer.byteLength(content) }
}
const ledgerFor = (files) => ({ skillId: 'demo', version: '1.0.0', appId: 'app', state: 'installed', installedAt: '', updatedAt: '', files: files.map((f) => ({ path: f.rel, sha256: f.sha256, bytes: f.bytes })), retained: [] })

test('install transaction lands files + ledger, leaves no journal behind', async () => {
  const root = tempDir()
  const files = [plan('SKILL.md', '# demo\n'), plan('references/a.md', 'alpha\n')]
  const result = await runInstallTransaction({ targetFs: fs, agentSkillDir: `${root}/.claude/skills`, skillId: 'demo', files, ledger: ledgerFor(files), keepBackup: false, dryRun: false })
  assert.equal(await fs.readFile(`${result.targetDir}/SKILL.md`), '# demo\n')
  const ledger = await readLedger(fs, result.targetDir)
  assert.equal(ledger.version, '1.0.0')
  const comparison = await compareInstalledFiles(fs, result.targetDir, ledger)
  assert.deepEqual(comparison, { changed: [], missing: [], extra: [] })
})

test('dry run reports without touching the filesystem', async () => {
  const root = tempDir()
  const files = [plan('SKILL.md', 'x')]
  const result = await runInstallTransaction({ targetFs: fs, agentSkillDir: `${root}/.claude/skills`, skillId: 'demo', files, ledger: ledgerFor(files), keepBackup: false, dryRun: true })
  assert.equal(result.staged, 1)
  assert.equal(await fs.exists(result.targetDir), false)
})

test('force update keeps old dir as backup; plain update replaces in place', async () => {
  const root = tempDir()
  const dir = `${root}/.claude/skills`
  const files = [plan('SKILL.md', 'v1')]
  await runInstallTransaction({ targetFs: fs, agentSkillDir: dir, skillId: 'demo', files, ledger: ledgerFor(files), keepBackup: false, dryRun: false })
  const v2 = [plan('SKILL.md', 'v2')]
  await runInstallTransaction({ targetFs: fs, agentSkillDir: dir, skillId: 'demo', files: v2, ledger: { ...ledgerFor(v2), version: '2.0.0' }, keepBackup: true, dryRun: false })
  assert.equal(await fs.readFile(`${dir}/demo/SKILL.md`), 'v2')
  const leftovers = (await fs.listDir(dir)).filter((e) => e.name.includes('yworkbench-backup'))
  assert.equal(leftovers.length, 1)
})

test('stale staging journals are recovered before the next action', async () => {
  const root = tempDir()
  const dir = `${root}/.claude/skills`
  await fs.mkdir(dir)
  const staging = stagingDirOf(dir, 'demo', '19700101000000')
  await fs.mkdir(staging)
  await fs.writeFile(`${staging}/journal.json`, JSON.stringify({ skillId: 'demo', createdAt: '', targetDir: `${dir}/demo`, oldDir: `${dir}/.yworkbench-old-demo-19700101000000`, steps: [] }))
  await fs.mkdir(`${dir}/.yworkbench-old-demo-19700101000000`)
  await fs.writeFile(`${dir}/.yworkbench-old-demo-19700101000000/SKILL.md`, 'rescue')
  const notices = await recoverStaleInstallJournals(fs, dir)
  assert.ok(notices.some((n) => n.includes('restored')))
  assert.equal(await fs.readFile(`${dir}/demo/SKILL.md`), 'rescue')
  assert.equal(await fs.exists(staging), false)
})

test('uninstall: clean files removed; tampered file and extras retained, then cleanup finishes', async () => {
  const root = tempDir()
  const dir = `${root}/.claude/skills`
  const files = [plan('SKILL.md', 'orig'), plan('references/a.md', 'alpha')]
  await runInstallTransaction({ targetFs: fs, agentSkillDir: dir, skillId: 'demo', files, ledger: ledgerFor(files), keepBackup: false, dryRun: false })
  await fs.writeFile(`${dir}/demo/SKILL.md`, 'tampered')
  await fs.writeFile(`${dir}/demo/extra.txt`, 'x')

  const ledger = await readLedger(fs, `${dir}/demo`)
  const first = await runUninstall(fs, `${dir}/demo`, ledger)
  assert.deepEqual(first.removed, ['references/a.md'])
  assert.deepEqual(first.retained, ['SKILL.md', 'extra.txt'])
  assert.equal(first.state, 'partial_uninstall')

  const partial = await readLedger(fs, `${dir}/demo`)
  assert.equal(partial.state, 'partial_uninstall')
  const cleaned = await runCleanup(fs, `${dir}/demo`, partial)
  assert.deepEqual(cleaned.sort(), ['SKILL.md', 'extra.txt'])
  assert.equal(await fs.exists(`${dir}/demo`), false)

  // second scenario: untouched install uninstalls fully
  const files2 = [plan('SKILL.md', 'orig')]
  await runInstallTransaction({ targetFs: fs, agentSkillDir: dir, skillId: 'demo', files: files2, ledger: ledgerFor(files2), keepBackup: false, dryRun: false })
  const clean = await runUninstall(fs, `${dir}/demo`, await readLedger(fs, `${dir}/demo`))
  assert.equal(clean.state, 'not_installed')
  assert.equal(clean.ledgerDeleted, true)
  assert.equal(await fs.exists(`${dir}/demo`), false)
})

test('buildSkillFilePlan strips the skill dir prefix and hashes contents', async () => {
  const root = tempDir()
  await fs.mkdir(`${root}/demo/references`)
  await fs.writeFile(`${root}/demo/SKILL.md`, 'body')
  await fs.writeFile(`${root}/demo/references/a.md`, 'alpha')
  const entry = { id: 'demo', version: '1.0.0', summary: { zh: 'a', en: 'b' }, entry: 'demo/SKILL.md', files: ['demo/SKILL.md', 'demo/references/**'], agents: ['claude'] }
  const built = await buildSkillFilePlan(fs, root, entry)
  assert.deepEqual(built.map((f) => f.rel).sort(), ['SKILL.md', 'references/a.md'])
  assert.equal(built.find((f) => f.rel === 'SKILL.md').sha256, hashContent('body'))
})
