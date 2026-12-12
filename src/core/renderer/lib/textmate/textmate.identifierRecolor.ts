/**
 * TextMate 分词只负责"语法认识的东西"；没有语言服务的普通标识符会落在默认前景色上，
 * 看起来一片黑。VS Code 装了语言服务器后靠 semantic tokens 给变量上色，这里用一层
 * 后处理做近似：把落在默认前景色上的标识符统一换成主题的变量色。
 *
 * 只做"标识符补色"，不动语法已经给出颜色的 token；不区分声明/引用、参数/属性/局部变量
 * （VS Code 默认主题里它们本来也是同一个变量色）。
 */

/** 编码 token 元数据里前景色占 9 位，起始位 15（与 Monaco TokenMetadata 一致）。 */
const FOREGROUND_OFFSET = 15
const FOREGROUND_MASK = 0x1ff

const IDENTIFIER_PATTERN = /[A-Za-z_][A-Za-z0-9_]*/g

/**
 * 这些语言的"默认前景文字"是正文/配置值本身，不是待补色的标识符：
 * - 标记/正文：Markdown、HTML 系、模板、LaTeX、diff、日志、CSV、org 等
 * - 配置：YAML / TOML / INI / properties / Dockerfile / Makefile / XML 等
 * - 样式表：CSS 系的默认色文字多是选择器与值，补色反而脏
 * - Shell 系：裸词通常是命令或参数，补蓝后与 VS Code 差异更明显
 * - PHP：可内嵌 HTML，正文会被误染
 * 其余语言（TS/JS、Python、Go、Rust、Java、C 系、Ruby、SQL 等）统一补色。
 */
const CONTENT_LANGUAGE_IDS = new Set([
  'markdown',
  'mdx',
  'mdc',
  'html',
  'html-derivative',
  'vue',
  'svelte',
  'astro',
  'pug',
  'handlebars',
  'liquid',
  'twig',
  'blade',
  'erb',
  'edge',
  'jinja',
  'jinja-html',
  'razor',
  'php',
  'plaintext',
  'diff',
  'log',
  'http',
  'csv',
  'tsv',
  'latex',
  'tex',
  'bibtex',
  'asciidoc',
  'rst',
  'org',
  'yaml',
  'toml',
  'ini',
  'dotenv',
  'properties',
  'dockerfile',
  'make',
  'cmake',
  'xml',
  'xsl',
  'desktop',
  'nginx',
  'systemd',
  'apache',
  'ssh-config',
  'css',
  'scss',
  'less',
  'sass',
  'stylus',
  'postcss',
  'shell',
  'bash',
  'zsh',
  'fish',
  'bat',
  'powershell',
])

export function shouldRecolorIdentifiers(languageId: string): boolean {
  return !CONTENT_LANGUAGE_IDS.has(languageId)
}

/**
 * 把落在默认前景色（`defaultColorIndexes`）里的标识符改写成变量色。
 *
 * - `tokens` 是 vscode-textmate `tokenizeLine2` 的输出：[start, metadata, start, metadata, ...]
 * - 一个 token 可能同时含空格与标识符（同色会被合并），因此需要按标识符边界拆 token
 * - 只改前景色位，其余元数据（字体样式、语言 id 等）原样保留
 */
export function recolorIdentifierTokens(line: string, tokens: Uint32Array, variableColorIndex: number, defaultColorIndexes: ReadonlySet<number>): Uint32Array {
  if (variableColorIndex < 0 || variableColorIndex > FOREGROUND_MASK || defaultColorIndexes.size === 0) {
    return tokens
  }

  const rebuilt: number[] = []
  let changed = false

  for (let i = 0; i < tokens.length; i += 2) {
    const start = tokens[i]
    const metadata = tokens[i + 1]
    const end = i + 2 < tokens.length ? tokens[i + 2] : line.length
    const foreground = (metadata >>> FOREGROUND_OFFSET) & FOREGROUND_MASK

    if (!defaultColorIndexes.has(foreground)) {
      rebuilt.push(start, metadata)
      continue
    }

    const text = line.slice(start, end)
    IDENTIFIER_PATTERN.lastIndex = 0
    let cursor = 0
    let matched = false
    let match = IDENTIFIER_PATTERN.exec(text)
    while (match) {
      matched = true
      const matchStart = match.index
      if (matchStart > cursor) {
        rebuilt.push(start + cursor, metadata)
      }
      const recoloredMetadata = (metadata & ~(FOREGROUND_MASK << FOREGROUND_OFFSET)) | (variableColorIndex << FOREGROUND_OFFSET)
      rebuilt.push(start + matchStart, recoloredMetadata >>> 0)
      cursor = matchStart + match[0].length
      match = IDENTIFIER_PATTERN.exec(text)
    }

    if (!matched) {
      rebuilt.push(start, metadata)
      continue
    }
    if (cursor < text.length) {
      rebuilt.push(start + cursor, metadata)
    }
    changed = true
  }

  return changed ? Uint32Array.from(rebuilt) : tokens
}
