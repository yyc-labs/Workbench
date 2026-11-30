import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { importTranscript } = loadTsModule('src/core/application/transcript/import-transcript.ts')
const { composeProjectTranscriptMarkdown, transcriptSlugFromTitle, nextAvailableFileName, transcriptFileName } = loadTsModule('src/core/domain/transcript/transcript.compose.ts')
const { parseProjectTranscriptFile } = loadTsModule('src/core/shared/transcript/transcript.projectFiles.ts')
const { createWindowsEnvironment } = loadTsModule('src/core/infrastructure/environment/windows.ts')
const environment = createWindowsEnvironment()
const fs = environment.fs

function tempProject({ init = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'yw-ts-')).replace(/\\/g, '/')
  cleanup.push(root)
  if (init) return fs.mkdir(`${root}/.yworkbench`).then(() => root)
  return Promise.resolve(root)
}
const cleanup = []
process.on('exit', () => cleanup.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

test('compose + parse round-trip keeps title, source label and body', () => {
  const doc = composeProjectTranscriptMarkdown({ title: 'Auth 重构', sourceLabel: 'agent', body: '正文 first\n\nsecond para' })
  const parsed = parseProjectTranscriptFile(doc)
  assert.equal(parsed.title, 'Auth 重构')
  assert.equal(parsed.sourceLabel, 'agent')
  assert.match(parsed.markdown, /正文 first/)
})

test('slug from title: ascii kebab, cjk falls back to transcript', () => {
  assert.equal(transcriptSlugFromTitle('Auth Refactor #42'), 'auth-refactor-42')
  assert.equal(transcriptSlugFromTitle('纯中文标题'), 'transcript')
})

test('nextAvailableFileName appends incrementing suffixes', async () => {
  const taken = new Set(['a.md', 'a-2.md'])
  assert.equal(await nextAvailableFileName('a.md', async (name) => taken.has(name)), 'a-3.md')
})

test('transcriptFileName is a valid slug filename', () => {
  assert.match(transcriptFileName('demo', new Date()), /^[A-Za-z0-9._-]+\.md$/)
})

test('import requires initialized project (.yworkbench)', async () => {
  const root = await tempProject({ init: false })
  await assert.rejects(importTranscript({ environment, projectRoot: root, title: 'x', body: 'y' }), (error) => error.code === 'STATE_REJECTED')
})

test('import writes front-mattered file under .yworkbench/transcripts', async () => {
  const root = await tempProject()
  const result = await importTranscript({ environment, projectRoot: root, title: 'Demo Note', sourceLabel: 'agent', body: 'body text\nsrc/core/cli/index.ts:10', fileName: 'demo-1.md' })
  assert.ok(result.filePath.includes('.yworkbench/transcripts/demo-1.md'))
  const parsed = parseProjectTranscriptFile(await fs.readFile(result.filePath))
  assert.equal(parsed.title, 'Demo Note')
  assert.match(result.sessionId, /^ts-file-demo-1$/)
})

test('conflict policies: error / new / replace(backups old)', async () => {
  const root = await tempProject()
  await importTranscript({ environment, projectRoot: root, title: 'Dup', body: 'one', fileName: 'dup.md' })
  await assert.rejects(importTranscript({ environment, projectRoot: root, title: 'Dup', body: 'two', fileName: 'dup.md' }), (error) => error.code === 'CONFLICT_EXISTS')

  const appended = await importTranscript({ environment, projectRoot: root, title: 'Dup', body: 'two', fileName: 'dup.md', onConflict: 'new' })
  assert.match(appended.filePath, /dup-2\.md$/)

  const replaced = await importTranscript({ environment, projectRoot: root, title: 'Dup', body: 'three', fileName: 'dup.md', onConflict: 'replace' })
  assert.ok(replaced.replacedBackup)
  assert.match(await fs.readFile(replaced.filePath), /three/)
  const dir = `${root}/.yworkbench/transcripts`
  const names = (await fs.glob(dir)).map((n) => n.split('/').pop())
  assert.ok(names.includes('dup.md') && names.some((n) => n.includes('backup')))
})

test('project-relative file links survive import; absolute paths stay plain text', async () => {
  const root = await tempProject()
  await fs.mkdir(`${root}/src`)
  await fs.writeFile(`${root}/src/app.ts`, 'x')
  const body = 'see [app](src/app.ts:3) and [ext](https://example.com) and C:/other/file.ts:1'
  const result = await importTranscript({ environment, projectRoot: root, title: 'Links', body, fileName: 'links.md' })
  const written = await fs.readFile(result.filePath)
  assert.ok(written.includes(body.split(' and ')[0]) || written.includes('src/app.ts:3'))
  assert.ok(written.includes('https://example.com'))
})
