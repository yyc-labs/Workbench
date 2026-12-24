import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const helpers = loadTsModule('src/core/renderer/pages/code/code.transcriptProjectFiles.ts')

const { buildTranscriptTitleByPath, isProjectTranscriptsDirectory, projectTranscriptFilePath, resolveTranscriptDrawerReference, resolveTranscriptReferenceClickTarget, transcriptSlugFromProjectRelativePath } = helpers

test('transcript slug helper only matches direct .yworkbench/transcripts/<slug>.md children', () => {
  assert.equal(transcriptSlugFromProjectRelativePath('.yworkbench/transcripts/2026-12-21-auth.md'), '2026-12-21-auth')
  assert.equal(transcriptSlugFromProjectRelativePath('.yworkbench\\transcripts\\demo.md'), 'demo')
  assert.equal(transcriptSlugFromProjectRelativePath('.yworkbench/transcripts/README.md'), null)
  assert.equal(transcriptSlugFromProjectRelativePath('.yworkbench/transcripts/nested/demo.md'), null)
  assert.equal(transcriptSlugFromProjectRelativePath('docs/demo.md'), null)
  assert.equal(isProjectTranscriptsDirectory('.yworkbench/transcripts/'), true)
  assert.equal(isProjectTranscriptsDirectory('.yworkbench/transcripts/nested'), false)
})

test('buildTranscriptTitleByPath maps only project-file summaries with fallback slug', () => {
  const map = buildTranscriptTitleByPath([
    { id: 'ts-file-auth', title: '鉴权改造记录' },
    { id: 'ts-file-empty', title: '  ' },
    { id: 'manual-123', title: '手动导入' },
    { id: 'ts-file-README', title: 'readme should be ignored' },
  ])
  assert.equal(map.get(projectTranscriptFilePath('auth')), '鉴权改造记录')
  assert.equal(map.get(projectTranscriptFilePath('empty')), 'empty')
  assert.equal(map.has('.yworkbench/transcripts/README.md'), false)
  assert.equal(
    [...map.keys()].every((key) => key.startsWith('.yworkbench/transcripts/')),
    true,
  )
})

test('resolveTranscriptReferenceClickTarget matches direct and inline references', () => {
  const session = {
    id: 'ts-file-auth',
    projectId: 'p',
    sourceType: 'project-file',
    title: 'T',
    rawText: '',
    markdownText: '',
    references: [
      {
        id: 'ts-file-auth-ref-0',
        sessionId: 'ts-file-auth',
        relativePath: 'src/a.ts',
        lineNumber: 12,
        label: 'src/a.ts:12',
        rawText: 'src/a.ts:12',
        href: 'transcript-ref://ts-file-auth-ref-0',
        refKey: 'k0',
        messageRange: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
      },
    ],
    createdAt: 0,
    updatedAt: 0,
  }
  const direct = resolveTranscriptReferenceClickTarget({
    href: 'transcript-ref://ts-file-auth-ref-0',
    session,
    transcriptId: 'ts-file-auth',
    transcriptTitle: 'T',
  })
  assert.deepEqual(direct, { transcriptId: 'ts-file-auth', referenceId: 'ts-file-auth-ref-0', transcriptTitle: 'T', relativePath: 'src/a.ts', view: 'reference' })

  const inlineMatched = resolveTranscriptReferenceClickTarget({
    href: `transcript-ref://inline/${encodeURIComponent('src/a.ts')}/12`,
    session,
    transcriptId: 'ts-file-auth',
    transcriptTitle: 'T',
  })
  assert.deepEqual(inlineMatched, { transcriptId: 'ts-file-auth', referenceId: 'ts-file-auth-ref-0', transcriptTitle: 'T', relativePath: 'src/a.ts', view: 'reference' })

  const inlineFallback = resolveTranscriptReferenceClickTarget({
    href: `transcript-ref://inline/${encodeURIComponent('src/b.ts')}/7`,
    session,
    transcriptId: 'ts-file-auth',
    transcriptTitle: 'T',
  })
  assert.equal(inlineFallback.referenceId, `inline/${encodeURIComponent('src/b.ts')}/7`)
  assert.equal(inlineFallback.relativePath, 'src/b.ts')
})

test('resolveTranscriptDrawerReference synthesizes inline reference with refKey', () => {
  const session = {
    id: 'ts-file-auth',
    projectId: 'p',
    sourceType: 'project-file',
    title: 'T',
    rawText: '',
    markdownText: '',
    references: [],
    createdAt: 0,
    updatedAt: 0,
  }
  const reference = resolveTranscriptDrawerReference(session, `inline/${encodeURIComponent('src/a.ts')}/12`)
  assert.ok(reference)
  assert.equal(reference.relativePath, 'src/a.ts')
  assert.equal(reference.lineNumber, 12)
  assert.ok(reference.refKey.length > 0)
  assert.equal(resolveTranscriptDrawerReference(session, 'unknown'), null)
})
