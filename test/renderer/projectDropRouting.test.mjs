import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { planDroppedPaths } = loadTsModule('src/core/renderer/app/projectDropRouting.ts')

test('planDroppedPaths previews the first previewable file and keeps folders as projects', () => {
  const plan = planDroppedPaths(['D:\\projects\\demo', 'D:\\docs\\note.md', 'D:\\pics\\a.png'])
  assert.equal(plan.previewPath, 'D:\\docs\\note.md')
  assert.deepEqual(plan.projectPaths, ['D:\\projects\\demo'])
})

test('planDroppedPaths previews images, code and documents without a project fallback', () => {
  assert.equal(planDroppedPaths(['/home/u/x.png']).previewPath, '/home/u/x.png')
  assert.equal(planDroppedPaths(['/home/u/x.ts']).previewPath, '/home/u/x.ts')
  assert.equal(planDroppedPaths(['/home/u/x.pdf']).previewPath, '/home/u/x.pdf')
  assert.deepEqual(planDroppedPaths(['/home/u/x.pdf']).projectPaths, [])
})

test('planDroppedPaths keeps non-previewable paths on the add-project path', () => {
  const plan = planDroppedPaths(['/home/u/archive.zip'])
  assert.equal(plan.previewPath, null)
  assert.deepEqual(plan.projectPaths, ['/home/u/archive.zip'])
})

test('planDroppedPaths trims, dedupes and ignores empty entries', () => {
  const plan = planDroppedPaths(['  ', '/home/u/a.md', '/home/u/a.md', ' /home/u/demo '])
  assert.equal(plan.previewPath, '/home/u/a.md')
  assert.deepEqual(plan.projectPaths, ['/home/u/demo'])
})

test('planDroppedPaths returns an empty plan for empty input', () => {
  assert.deepEqual(planDroppedPaths([]), { previewPath: null, projectPaths: [] })
})
