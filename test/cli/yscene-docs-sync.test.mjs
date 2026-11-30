import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { YSCENE_MINIMAL_TEMPLATE, SCENE_DOC_TOPICS } = loadTsModule('src/core/domain/yscene/templates.ts')
const { parseSceneManifest } = loadTsModule('src/core/domain/yscene/parser.ts')
const { validateScene } = loadTsModule('src/core/domain/yscene/validate.ts')
const { YSCENE_DIAGNOSTIC_CODES } = loadTsModule('src/core/shared/yworkbenchContract.ts')

test('minimal template is a valid manifest and contains no include/resource-existence needs', () => {
  const parsed = parseSceneManifest({ manifest: JSON.parse(YSCENE_MINIMAL_TEMPLATE), sceneRelativePath: 'scenes/demo.yscene' })
  assert.ok(parsed.ok, JSON.stringify(parsed.diagnostics))
})

test('validateScene ≡ expand + parse for a plain manifest', async () => {
  const source = YSCENE_MINIMAL_TEMPLATE
  const viaDomain = await validateScene({
    source,
    sceneRelativePath: 'scenes/demo.yscene',
    readFile: async () => {
      throw new Error('no includes to read')
    },
  })
  assert.ok(viaDomain.graph)
  const direct = parseSceneManifest({ manifest: JSON.parse(source), sceneRelativePath: 'scenes/demo.yscene' })
  assert.deepEqual(
    viaDomain.graph.instances.map((i) => i.id),
    direct.graph.instances.map((i) => i.id),
  )
  assert.deepEqual(
    viaDomain.diagnostics.filter((d) => d.level === 'error'),
    direct.diagnostics.filter((d) => d.level === 'error'),
  )
})

test('every doc topic ships a references file readable by scene docs', () => {
  for (const topic of SCENE_DOC_TOPICS) {
    assert.ok(existsSync(resolveFromRepo(`skills/yscene/references/${topic}.md`)), `missing skills/yscene/references/${topic}.md`)
  }
})

test('examples.md embeds the init template verbatim', () => {
  const examples = readFileSync(resolveFromRepo('skills/yscene/references/examples.md'), 'utf8')
  assert.ok(examples.includes(YSCENE_MINIMAL_TEMPLATE.trim()), 'examples.md drifted from YSCENE_MINIMAL_TEMPLATE')
})

test('diagnostic-codes.md documents every stable code', () => {
  const doc = readFileSync(resolveFromRepo('skills/yscene/references/diagnostic-codes.md'), 'utf8')
  assert.equal(new Set(YSCENE_DIAGNOSTIC_CODES).size, YSCENE_DIAGNOSTIC_CODES.length)
  for (const code of YSCENE_DIAGNOSTIC_CODES) {
    assert.ok(doc.includes(`\`${code}\``), `diagnostic-codes.md missing ${code}`)
  }
})
