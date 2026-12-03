import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { AGENT_SKILL_TARGETS, findAgentSkillTarget } = loadTsModule('src/core/shared/agentSkillTargets.ts')
const { AGENT_HISTORY_AGENTS } = loadTsModule('src/core/shared/types/agentHistory.ts')
const { parseSkillManifest, expandManifestFiles, compareSkillVersion } = loadTsModule('src/core/shared/agentSkillManifest.ts')
const { LOCAL_AGENT_SKILL_IDS } = loadTsModule('src/core/shared/localAgent/skills.ts')
const { readLocalAgentSkillCatalog, readLocalAgentSkillFile } = loadTsModule('src/core/electron/main/local-agent/skills.ts')
const { readSkillTool } = loadTsModule('src/core/electron/main/local-agent/tools/skill-tools.ts')

test('skill target roster covers every history agent exactly once', () => {
  const ids = AGENT_SKILL_TARGETS.map((t) => t.agent)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual([...ids].sort(), [...AGENT_HISTORY_AGENTS].sort())
})

test('supported targets declare relative skill dirs; verified ones carry https evidence', () => {
  for (const target of AGENT_SKILL_TARGETS) {
    if (target.supported) {
      assert.match(target.userSkillDir, /^[^/\\].*\/skills$|^\.[^/\\]+\/skills$/)
      assert.ok(target.projectSkillDir, `${target.agent} needs a project skill dir`)
    }
    if (target.confidence === 'verified') {
      assert.equal(target.verification?.method, 'official-doc', `${target.agent} verified without evidence`)
      assert.ok((target.verification?.source ?? '').length > 0, `${target.agent} verified without source`)
    }
  }
})

test('findAgentSkillTarget hits and misses', () => {
  assert.equal(findAgentSkillTarget('claude')?.supported, true)
  assert.equal(findAgentSkillTarget('nope'), undefined)
})

test('repo skills/manifest.json parses clean', () => {
  const raw = readFileSync(resolveFromRepo('skills/manifest.json'), 'utf8')
  const parsed = parseSkillManifest(raw)
  assert.ok(parsed.ok, JSON.stringify(parsed.diagnostics))
  const ids = parsed.manifest.skills.map((s) => s.id)
  assert.ok(ids.includes('yscene') && ids.includes('transcript-import'))
  for (const skill of parsed.manifest.skills) {
    for (const agent of skill.agents) assert.ok(findAgentSkillTarget(agent)?.supported, `${skill.id} lists unsupported agent ${agent}`)
  }
})

test('local agent skill whitelist is declared in the bundled manifest', () => {
  const raw = readFileSync(resolveFromRepo('skills/manifest.json'), 'utf8')
  const parsed = parseSkillManifest(raw)
  assert.ok(parsed.ok, JSON.stringify(parsed.diagnostics))
  const ids = parsed.manifest.skills.map((s) => s.id)
  for (const id of LOCAL_AGENT_SKILL_IDS) assert.ok(ids.includes(id), `local agent skill ${id} is missing from skills/manifest.json`)
  assert.ok(existsSync(resolveFromRepo('skills/run-tasks/SKILL.md')))
  assert.ok(existsSync(resolveFromRepo('skills/run-tasks/SKILL.zh.md')))
})

test('local agent skill catalog follows the whitelist order and reads entry/reference files', async () => {
  const root = resolveFromRepo('skills')
  const catalog = await readLocalAgentSkillCatalog(root)
  assert.deepEqual(
    catalog.map((entry) => entry.id),
    [...LOCAL_AGENT_SKILL_IDS],
  )
  const entry = await readLocalAgentSkillFile(root, 'yscene')
  assert.equal(entry.file, 'yscene/SKILL.md')
  assert.match(entry.content, /YScene/)
  const reference = await readLocalAgentSkillFile(root, 'yscene', 'references/protocol.md')
  assert.equal(reference.file, 'yscene/references/protocol.md')
  assert.ok(reference.content.length > 0)
})

test('read_skill returns the skill text in data for the model', async () => {
  const root = resolveFromRepo('skills')
  const result = await readSkillTool({ id: 'yscene' }, { skillsRoot: root })
  assert.equal(result.ok, true)
  assert.equal(result.data.file, 'yscene/SKILL.md')
  assert.match(result.data.content, /YScene/)
  await assert.rejects(readSkillTool({ id: 'nope' }, { skillsRoot: root }), (error) => error.code === 'UNKNOWN_TOOL')
})

test('local agent skill reader rejects traversal, absolute paths and non-markdown files', async () => {
  const root = resolveFromRepo('skills')
  await assert.rejects(readLocalAgentSkillFile(root, 'yscene', '../manifest.json'), (error) => error.code === 'SKILL_FILE_INVALID')
  await assert.rejects(readLocalAgentSkillFile(root, 'yscene', 'C:/Windows/system.ini'), (error) => error.code === 'SKILL_FILE_INVALID')
  await assert.rejects(readLocalAgentSkillFile(root, 'yscene', 'scripts/auto_commit.ps1'), (error) => error.code === 'SKILL_FILE_INVALID')
  await assert.rejects(readLocalAgentSkillFile(root, 'nope'), (error) => error.code === 'UNKNOWN_SKILL')
})

function codes(result) {
  return result.diagnostics.map((d) => d.code)
}

test('parseSkillManifest reports stable diagnostic codes', () => {
  assert.deepEqual(codes(parseSkillManifest('{')), ['manifest.invalid-json'])
  assert.deepEqual(codes(parseSkillManifest(JSON.stringify({ manifestVersion: 2, skills: [] }))), ['manifest.version-unsupported'])
  const entry = { id: 'ok', version: '1.0.0', summary: { zh: '中', en: 'en' }, entry: 'ok/SKILL.md', files: ['ok/SKILL.md'], agents: ['claude'] }
  assert.deepEqual(codes(parseSkillManifest(JSON.stringify({ manifestVersion: 1, skills: [entry, entry] }))), ['manifest.skill.duplicate-id'])
  assert.deepEqual(codes(parseSkillManifest(JSON.stringify({ manifestVersion: 1, skills: [{ ...entry, id: 'Bad ID' }] }))), ['manifest.skill.bad-id'])
  assert.deepEqual(codes(parseSkillManifest(JSON.stringify({ manifestVersion: 1, skills: [{ ...entry, entry: 'other/SKILL.md' }] }))), ['manifest.skill.entry-outside-dir'])
  assert.deepEqual(codes(parseSkillManifest(JSON.stringify({ manifestVersion: 1, skills: [{ ...entry, files: [] }] }))), ['manifest.skill.bad-files'])
  assert.ok(parseSkillManifest(JSON.stringify({ manifestVersion: 1, skills: [entry] })).ok)
})

test('expandManifestFiles matches exact paths and dir/** globs, deduped and sorted', () => {
  const entry = { id: 's', version: '1', summary: { zh: 'a', en: 'b' }, entry: 's/SKILL.md', files: ['s/SKILL.md', 's/references/**'], agents: ['claude'] }
  const available = ['s/SKILL.md', 's/references/b.md', 's/references/a.md', 's/other.md', 't/SKILL.md']
  assert.deepEqual(expandManifestFiles(entry, available), ['s/SKILL.md', 's/references/a.md', 's/references/b.md'])
})

test('compareSkillVersion orders dotted numeric versions', () => {
  assert.equal(compareSkillVersion('1.0.0', '1.0.1'), -1)
  assert.equal(compareSkillVersion('1.10', '1.9'), 1)
  assert.equal(compareSkillVersion('2', '2.0.0'), 0)
})
