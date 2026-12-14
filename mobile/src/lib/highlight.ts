import Prism from 'prismjs'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-csharp'
import 'prismjs/components/prism-css'
import 'prismjs/components/prism-diff'
import 'prismjs/components/prism-docker'
import 'prismjs/components/prism-go'
import 'prismjs/components/prism-graphql'
import 'prismjs/components/prism-ini'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-jsx'
import 'prismjs/components/prism-kotlin'
import 'prismjs/components/prism-less'
import 'prismjs/components/prism-markdown'
import 'prismjs/components/prism-markup-templating'
import 'prismjs/components/prism-php'
import 'prismjs/components/prism-protobuf'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-ruby'
import 'prismjs/components/prism-rust'
import 'prismjs/components/prism-sass'
import 'prismjs/components/prism-scss'
import 'prismjs/components/prism-sql'
import 'prismjs/components/prism-swift'
import 'prismjs/components/prism-toml'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-tsx'
import 'prismjs/components/prism-yaml'

// prismjs 靠 window.Prism 让上面这些语言插件挂载语法；manual 关掉它自己的 DOM 扫描，
// 高亮只由 CodeBlock 显式调用，避免 React 重新渲染时被重复处理。
const globalPrism = window as unknown as { Prism?: typeof Prism }
globalPrism.Prism = Prism
Prism.manual = true

/** 会话正文里常见的围栏语言写法，统一映射到 prism 的 grammar 名。 */
const LANGUAGE_ALIASES: Record<string, string> = {
  bash: 'bash',
  c: 'c',
  cc: 'cpp',
  cfg: 'ini',
  cjs: 'javascript',
  conf: 'ini',
  console: 'bash',
  cpp: 'cpp',
  cs: 'csharp',
  css: 'css',
  cts: 'typescript',
  cxx: 'cpp',
  diff: 'diff',
  docker: 'docker',
  dockerfile: 'docker',
  gql: 'graphql',
  graphql: 'graphql',
  h: 'c',
  hpp: 'cpp',
  html: 'markup',
  ini: 'ini',
  java: 'java',
  javascript: 'javascript',
  js: 'javascript',
  json: 'json',
  jsonc: 'json',
  jsx: 'jsx',
  kt: 'kotlin',
  kts: 'kotlin',
  less: 'less',
  md: 'markdown',
  mdx: 'markdown',
  mjs: 'javascript',
  mts: 'typescript',
  patch: 'diff',
  php: 'php',
  plaintext: 'plain',
  proto: 'protobuf',
  py: 'python',
  python: 'python',
  rb: 'ruby',
  rs: 'rust',
  ruby: 'ruby',
  rust: 'rust',
  sass: 'sass',
  scss: 'scss',
  sh: 'bash',
  shell: 'bash',
  sql: 'sql',
  svelte: 'markup',
  swift: 'swift',
  text: 'plain',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'tsx',
  txt: 'plain',
  typescript: 'typescript',
  // 共享语言推断给 .tsx/.jsx 的是独立 id，移动端预览按 prism 的语法名兜回。
  typescriptreact: 'tsx',
  javascriptreact: 'jsx',
  vue: 'markup',
  xml: 'markup',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'bash',
  go: 'go',
  golang: 'go',
}

/** Prism 的 TS/TSX 只给关键字、字符串、函数名上色，普通标识符是裸文本，这里补成变量色。 */
const IDENTIFIER_COLOR_GRAMMARS = new Set(['typescript', 'tsx'])

/** JSX 里的表达式容器：即使外层 tag 被跳过，也要继续下钻给内部代码补色。 */
const TRAVERSE_TOKEN_CLASSES = new Set(['script', 'spread'])

/** 这些 token 内部不是可着色的变量（字符串、注释、已命名的符号、JSX 文本等），整段跳过。 */
const SKIP_TOKEN_CLASSES = new Set([
  'attr-name',
  'attr-value',
  'boolean',
  'builtin',
  'cdata',
  'char',
  'class-name',
  'comment',
  'constant',
  'deleted',
  'doctype',
  'function',
  'inserted',
  'key',
  'keyword',
  'number',
  'operator',
  'plain-text',
  'prolog',
  'property',
  'punctuation',
  'regex',
  'script-punctuation',
  'string',
  'symbol',
  'tag',
  'url',
])

const HTML_CHUNK_PATTERN = /<[^>]*>|[^<]+/g
const SPAN_CLASS_PATTERN = /class="([^"]*)"/
// 第一组匹配 HTML 实体（&lt; 等），避免把实体里的字母当成标识符替换。
const IDENTIFIER_PATTERN = /(&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)|([A-Za-z_$][A-Za-z0-9_$]*)/g

function resolveSpanSkip(tag: string, parentSkip: boolean): boolean {
  const match = SPAN_CLASS_PATTERN.exec(tag)
  if (!match) return parentSkip
  const classes = match[1].split(/\s+/)
  if (classes.some((name) => TRAVERSE_TOKEN_CLASSES.has(name))) return false
  return parentSkip || classes.some((name) => SKIP_TOKEN_CLASSES.has(name))
}

function wrapPlainIdentifiers(text: string): string {
  return text.replace(IDENTIFIER_PATTERN, (source, _entity: string, identifier: string | undefined) => (identifier ? `<span class="token variable">${identifier}</span>` : source))
}

/**
 * 在 Prism 输出上补变量色：只处理不在 token span 内的裸文本。
 * JSX 表达式容器（script / spread / interpolation）不跳过，会继续下钻到内部标识符。
 */
function colorizeIdentifierTokens(html: string): string {
  const skipStack: boolean[] = []
  return html.replace(HTML_CHUNK_PATTERN, (chunk) => {
    if (chunk.startsWith('<')) {
      if (chunk.startsWith('</span')) {
        skipStack.pop()
      } else if (chunk.startsWith('<span')) {
        skipStack.push(resolveSpanSkip(chunk, skipStack[skipStack.length - 1] ?? false))
      }
      return chunk
    }
    return skipStack[skipStack.length - 1] ? chunk : wrapPlainIdentifiers(chunk)
  })
}

/**
 * 返回高亮后的 HTML 片段；语法未收录或语言未标注时返回 null，让调用方退回纯文本。
 * Prism 的 `highlight` 会先转义原文再加 token span，这里直接交给 dangerouslySetInnerHTML 是安全的。
 */
export function highlightCode(code: string, language: string | undefined): string | null {
  if (!language) return null
  const grammarName = LANGUAGE_ALIASES[language.toLowerCase()] ?? language.toLowerCase()
  const grammar = (Prism.languages as Record<string, Prism.Grammar | undefined>)[grammarName]
  if (!grammar || grammarName === 'plain') return null
  const html = Prism.highlight(code, grammar, grammarName)
  return IDENTIFIER_COLOR_GRAMMARS.has(grammarName) ? colorizeIdentifierTokens(html) : html
}
