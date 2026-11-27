import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { parseProjectTranscriptFile, normalizeProjectFileLinks, transcriptSlugFromFileName, projectFileSessionId, slugFromProjectFileSessionId, projectTranscriptsDirPath, buildTranscriptReadmeContent } = loadTsModule('src/core/shared/transcript/transcript.projectFiles.ts')
const { buildTranscriptSession } = loadTsModule('src/core/shared/transcript/transcript.parser.ts')

const KNOWN_FILES = new Set(['src/app.ts', 'docs/guide.md', 'src/utils/math.ts'])

function resolver(targetPath) {
  return KNOWN_FILES.has(targetPath) ? targetPath : null
}

test('projectTranscriptsDirPath follows the .yworkbench convention', () => {
  assert.equal(projectTranscriptsDirPath('/repo/project'), '/repo/project/.yworkbench/transcripts')
  assert.equal(projectTranscriptsDirPath('D:\\repo\\project\\'), 'D:\\repo\\project/.yworkbench/transcripts')
})

test('slug helpers round-trip and reject unsafe file names', () => {
  assert.equal(transcriptSlugFromFileName('session-01.md'), 'session-01')
  assert.equal(transcriptSlugFromFileName('bad../name.md'), null)
  assert.equal(transcriptSlugFromFileName('notes.txt'), null)
  assert.equal(transcriptSlugFromFileName('.hidden.md'), null)
  assert.equal(transcriptSlugFromFileName('README.md'), null)
  assert.equal(transcriptSlugFromFileName('readme.md'), null)
  const id = projectFileSessionId('session-01')
  assert.equal(id, 'ts-file-session-01')
  assert.equal(slugFromProjectFileSessionId(id), 'session-01')
  assert.equal(slugFromProjectFileSessionId('ts-2026-abc'), null)
})

test('buildTranscriptReadmeContent documents the directory contract', () => {
  const content = buildTranscriptReadmeContent('/repo/project')
  assert.match(content, /\/repo\/project\/\.yworkbench\/transcripts\/README\.md/)
  assert.match(content, /无需在文件里写时间字段/)
  assert.match(content, /\[src\/core\/shared\/rules\.ts:107\]\(src\/core\/shared\/rules\.ts\)/)
  assert.equal(transcriptSlugFromFileName('README.md'), null)
})

test('parseProjectTranscriptFile extracts scalar frontmatter and the markdown body', () => {
  const parsed = parseProjectTranscriptFile(['---', 'title: "Refactor chat flow"', 'source: claude-code', 'capturedAt: 2026-11-20T10:00:00Z', '---', '', '# Session', '- first turn'].join('\n'))
  assert.equal(parsed.title, 'Refactor chat flow')
  assert.equal(parsed.sourceLabel, 'claude-code')
  assert.equal(parsed.capturedAt, Date.parse('2026-11-20T10:00:00Z'))
  assert.equal(parsed.markdown.startsWith('# Session'), true)
})

test('parseProjectTranscriptFile leaves documents without frontmatter intact', () => {
  const raw = ['# Just markdown', '', '---', 'a: not frontmatter'].join('\n')
  const parsed = parseProjectTranscriptFile(raw)
  assert.equal(parsed.title, null)
  assert.equal(parsed.markdown, raw)
})

test('normalizeProjectFileLinks unwraps project file links but keeps web links and fences', () => {
  const input = ['See [src/app.ts:12](src/app.ts) for the entry.', 'Jump [docs/guide.md](docs/guide.md#L23) too.', 'Keep [the docs](https://example.com/a.md) as a link.', 'Keep image ![diagram](src/app.ts) untouched.', 'Unrelated [notes.md](notes.md) stays.', '```', '[src/app.ts:12](src/app.ts)', '```'].join('\n')

  const output = normalizeProjectFileLinks(input, resolver)
  assert.match(output, /See src\/app\.ts:12 for the entry\./)
  assert.match(output, /Jump docs\/guide\.md:23 too\./)
  assert.match(output, /\[the docs\]\(https:\/\/example\.com\/a\.md\)/)
  assert.match(output, /!\[diagram\]\(src\/app\.ts\)/)
  assert.match(output, /\[notes\.md\]\(notes\.md\)/)
  // Fenced block content is preserved verbatim.
  assert.match(output, /\[src\/app\.ts:12\]\(src\/app\.ts\)\n```/)
})

test('normalizeProjectFileLinks unwraps links whose target carries :line (no nested re-link)', () => {
  const input = ['career 走 [load_context](src/app.ts:214)，见 [L249](src/app.ts:249)。', 'Keep [x](docs/guide.md:23) too.'].join('\n')
  const output = normalizeProjectFileLinks(input, resolver)
  assert.equal(output, 'career 走 src/app.ts:214，见 src/app.ts:249。\nKeep docs/guide.md:23 too.')
})

test('project file documents produce sessions with transcript-ref links, no nesting', () => {
  const parsed = parseProjectTranscriptFile(['---', 'title: Chat refactor', 'source: external-tool', '---', '', 'Review [src/utils/math.ts:5](src/utils/math.ts) end.'].join('\n'))
  const markdown = normalizeProjectFileLinks(parsed.markdown, (target) => (target === 'src/utils/math.ts' ? target : null))
  const session = buildTranscriptSession(
    { projectId: 'project-1', sourceType: 'project-file', rawText: markdown, title: parsed.title },
    { sessionId: 'ts-file-chat.md'.replace('.md', ''), projectPath: '/repo/project', createdAt: 1000, title: parsed.title, isProjectFilePath: (relativePath) => relativePath === 'src/utils/math.ts' },
  )

  assert.equal(session.references.length, 1)
  assert.equal(session.references[0].relativePath, 'src/utils/math.ts')
  assert.equal(session.references[0].lineNumber, 5)
  // No nested-link corruption in the rendered markdown.
  assert.equal(session.markdownText.includes('][transcript-ref://'), false)
  assert.match(session.markdownText, /\[src\/utils\/math\.ts:5\]\(transcript-ref:\/\//)
})
