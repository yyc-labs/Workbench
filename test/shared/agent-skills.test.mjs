import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { AGENT_SKILL_TARGETS, findAgentSkillTarget } = loadTsModule('src/core/shared/agentSkillTargets.ts')
const { AGENT_HISTORY_AGENTS } = loadTsModule('src/core/shared/types/agentHistory.ts')
const { parseSkillManifest, expandManifestFiles, compareSkillVersion } = loadTsModule('src/core/shared/agentSkillManifest.ts')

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
