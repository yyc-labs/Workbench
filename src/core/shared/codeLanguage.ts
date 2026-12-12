/**
 * 项目文件 → 代码语言 id 的唯一事实来源。
 *
 * 语言 id 必须与 renderer 侧 TextMate 清单（`lib/textmate/tm-grammars.manifest.ts`）暴露的 id 对齐：
 * 清单里的语言 id 默认取 tm-grammars 的语法名，个别与 Monaco 内置 id 不一致的由
 * `LANGUAGE_ID_BY_GRAMMAR_NAME` 覆盖（shellscript→shell、docker→dockerfile、jsx→javascriptreact、tsx→typescriptreact）。
 * 未命中时回落 `plaintext`（无高亮），因此新增扩展名时两边要一起看。
 */

export const CODE_LANGUAGE_BY_EXTENSION: Record<string, string> = {
  // Web / 前端
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascriptreact',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.json5': 'json5',
  '.jsonl': 'jsonl',
  '.jsonnet': 'jsonnet',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'sass',
  '.less': 'less',
  '.pcss': 'postcss',
  '.postcss': 'postcss',
  '.styl': 'stylus',
  '.html': 'html',
  '.htm': 'html',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.astro': 'astro',
  '.pug': 'pug',
  '.jade': 'pug',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.mdx': 'mdx',
  '.mdc': 'mdc',

  // 系统 / 后端
  '.py': 'python',
  '.pyi': 'python',
  '.pyw': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.scala': 'scala',
  '.sc': 'scala',
  '.swift': 'swift',
  '.dart': 'dart',
  '.lua': 'lua',
  '.rb': 'ruby',
  '.rake': 'ruby',
  '.gemspec': 'ruby',
  '.php': 'php',
  '.phtml': 'php',
  '.pl': 'perl',
  '.pm': 'perl',
  '.r': 'r',
  '.jl': 'julia',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.erl': 'erlang',
  '.hrl': 'erlang',
  '.hs': 'haskell',
  '.clj': 'clojure',
  '.cljs': 'clojure',
  '.edn': 'clojure',
  '.elm': 'elm',
  '.nim': 'nim',
  '.zig': 'zig',
  '.v': 'v',
  '.odin': 'odin',
  '.gleam': 'gleam',
  '.cr': 'crystal',
  '.d': 'd',

  // C 系 / .NET
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.hxx': 'cpp',
  '.cs': 'csharp',
  '.m': 'objective-c',
  '.mm': 'objective-cpp',
  '.fs': 'fsharp',
  '.fsx': 'fsharp',
  '.vb': 'vb',

  // Shell / 脚本
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.ksh': 'shell',
  '.fish': 'fish',
  '.ps1': 'powershell',
  '.psm1': 'powershell',
  '.psd1': 'powershell',
  '.bat': 'bat',
  '.cmd': 'bat',

  // 配置 / 数据 / 标记
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.ini': 'ini',
  '.cfg': 'ini',
  '.conf': 'ini',
  '.properties': 'properties',
  '.xml': 'xml',
  '.svg': 'xml',
  '.plist': 'xml',
  '.xsl': 'xsl',
  '.xslt': 'xsl',
  '.sql': 'sql',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.proto': 'proto',
  '.prisma': 'prisma',
  '.hcl': 'hcl',
  '.tf': 'terraform',
  '.tfvars': 'terraform',
  '.dockerfile': 'dockerfile',
  '.mk': 'make',
  '.cmake': 'cmake',
  '.gradle': 'groovy',
  '.diff': 'diff',
  '.patch': 'diff',
  '.tex': 'latex',
  '.bib': 'bibtex',
  '.csv': 'csv',
  '.tsv': 'tsv',

  // 项目自有清单：.yscene 是 JSON 文本，源码视图按 json 高亮。
  '.yscene': 'json',
}

export const CODE_LANGUAGE_BY_FILENAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'make',
  gnumakefile: 'make',
  'cmakelists.txt': 'cmake',
  rakefile: 'ruby',
  gemfile: 'ruby',
  podfile: 'ruby',
  vagrantfile: 'ruby',
}

export const PLAINTEXT_LANGUAGE_ID = 'plaintext'

export function inferCodeLanguage(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase()
  const fileName = normalized.split('/').pop() ?? normalized

  const byFileName = CODE_LANGUAGE_BY_FILENAME[fileName]
  if (byFileName) return byFileName

  // Dockerfile / Dockerfile.dev 一类别名文件。
  if (fileName.startsWith('dockerfile.')) return 'dockerfile'

  // .env / .env.local 一类没有扩展名可判，按 ini 键值高亮。
  if (fileName === '.env' || fileName.startsWith('.env.')) return 'ini'
  if (fileName === '.envrc') return 'shell'

  const dotIndex = fileName.lastIndexOf('.')
  if (dotIndex <= 0) return PLAINTEXT_LANGUAGE_ID

  return CODE_LANGUAGE_BY_EXTENSION[fileName.slice(dotIndex)] ?? PLAINTEXT_LANGUAGE_ID
}
