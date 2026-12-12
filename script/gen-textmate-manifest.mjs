import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outputPath = resolve(repoRoot, 'src/core/renderer/lib/textmate/tm-grammars.manifest.ts')

const { grammars, injections } = await import('tm-grammars')

const IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/

function quote(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function quoteKey(value) {
  return IDENTIFIER_PATTERN.test(value) ? value : quote(value)
}

function metaToTs(entry) {
  const meta = { name: entry.name, scopeName: entry.scopeName }
  if (Array.isArray(entry.aliases) && entry.aliases.length > 0) meta.aliases = entry.aliases
  if (Array.isArray(entry.injectTo) && entry.injectTo.length > 0) meta.injectTo = entry.injectTo
  if (Array.isArray(entry.embeddedIn) && entry.embeddedIn.length > 0) meta.embeddedIn = entry.embeddedIn

  const parts = [`name: ${quote(meta.name)}`, `scopeName: ${quote(meta.scopeName)}`]
  if (meta.aliases) parts.push(`aliases: [${meta.aliases.map(quote).join(', ')}]`)
  if (meta.injectTo) parts.push(`injectTo: [${meta.injectTo.map(quote).join(', ')}]`)
  if (meta.embeddedIn) parts.push(`embeddedIn: [${meta.embeddedIn.map(quote).join(', ')}]`)
  return `{ ${parts.join(', ')} }`
}

const grammarMacros = grammars.map(metaToTs)
const injectionMacros = injections.map(metaToTs)
const loaderNames = [...grammars, ...injections].map((entry) => entry.name)

// 输出直接对齐 Biome 格式（单引号、行宽 320），避免生成后再被格式化出噪音 diff。
const lines = [
  '/**',
  ' * 由 script/gen-textmate-manifest.mjs 生成，请勿手改。',
  ' * 升级 tm-grammars 后执行 `npm run gen:textmate` 重新生成。',
  ' */',
  '',
  'export interface TextmateGrammarMeta {',
  '  /** tm-grammars 内的语法名，对应 grammars/<name>.json。 */',
  '  name: string',
  '  scopeName: string',
  '  aliases?: string[]',
  '  /** 注入型语法：注入到这些 scope。 */',
  '  injectTo?: string[]',
  '  /** 未声明 injectTo 时，按这些语言名反查目标 scope。 */',
  '  embeddedIn?: string[]',
  '}',
  '',
  'export const TEXTMATE_GRAMMARS: TextmateGrammarMeta[] = [',
  ...grammarMacros.map((macro) => `  ${macro},`),
  ']',
  '',
  'export const TEXTMATE_INJECTIONS: TextmateGrammarMeta[] = [',
  ...injectionMacros.map((macro) => `  ${macro},`),
  ']',
  '',
  'export const TEXTMATE_GRAMMAR_LOADERS: Record<string, () => Promise<unknown>> = {',
  ...loaderNames.map((name) => `  ${quoteKey(name)}: () => import(${quote(`tm-grammars/grammars/${name}.json`)}),`),
  '}',
  '',
]

await mkdir(dirname(outputPath), { recursive: true })
await writeFile(outputPath, lines.join('\n'), 'utf8')

console.log(`[gen-textmate-manifest] ${grammars.length} grammars / ${injections.length} injections -> ${outputPath}`)
