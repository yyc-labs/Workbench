import Prism from 'prismjs'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-css'
import 'prismjs/components/prism-diff'
import 'prismjs/components/prism-go'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-jsx'
import 'prismjs/components/prism-markdown'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-rust'
import 'prismjs/components/prism-sql'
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
  console: 'bash',
  cpp: 'cpp',
  css: 'css',
  cxx: 'cpp',
  diff: 'diff',
  docker: 'docker',
  html: 'markup',
  java: 'java',
  javascript: 'javascript',
  js: 'javascript',
  json: 'json',
  jsonc: 'json',
  jsx: 'jsx',
  md: 'markdown',
  mdx: 'markdown',
  patch: 'diff',
  plaintext: 'plain',
  py: 'python',
  python: 'python',
  rs: 'rust',
  rust: 'rust',
  sh: 'bash',
  shell: 'bash',
  sql: 'sql',
  text: 'plain',
  ts: 'typescript',
  tsx: 'tsx',
  txt: 'plain',
  typescript: 'typescript',
  xml: 'markup',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'bash',
  go: 'go',
  golang: 'go',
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
  return Prism.highlight(code, grammar, grammarName)
}
