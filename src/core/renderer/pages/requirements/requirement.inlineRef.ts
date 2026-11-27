import type { RequirementPathReference } from './requirement.imagePaste'

export type InlineRefKind = 'file' | 'directory' | 'image'

/** 正文里的一枚引用标识：位置（字符区间）、原样文本、还原胶囊/缩略图所需的路径。 */
export type InlineRefToken = {
  start: number
  end: number
  /** 正文里的原样 Markdown 文本，删除/移动都按这段做。 */
  text: string
  kind: InlineRefKind
  /**
   * 文件/目录相对项目根（不含尾斜杠）；图片相对需求正文目录
   * （`.attachments/x.png`，因为正文里的引用就是 `./x.png`，渲染时按正文所在目录解析）。
   */
  relativePath: string
  label: string
}

const REF_PATTERN = /(!?)\[([^\]\n]*)\]\(([^)\n]*)\)/g
/** 真正的网络/绝对链接不算引用标识，只有我们自己生成的那两种形态才算。 */
const EXTERNAL_TARGET_PATTERN = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i

/**
 * 正文里的路径引用标识：文件夹带尾斜杠，渲染与还原胶囊时都看得出它是目录。
 * （Markdown 解析端会折叠空段，`src/` 仍能解析到 src 目录本身。）
 */
export function requirementFileLink(relativePath: string, kind: 'file' | 'directory' = 'file'): string {
  const normalized = relativePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized) return ''
  const target = kind === 'directory' ? `${normalized}/` : normalized
  return `[${target}](${target})`
}

/** 引用对象 → 正文标识。 */
export function requirementPathReferenceLink(reference: RequirementPathReference): string {
  return requirementFileLink(reference.relativePath, reference.kind)
}

function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  return trimmed.split('/').pop() || path
}

function toToken(match: string, start: number, bang: string, label: string, target: string): InlineRefToken | null {
  const end = start + match.length
  if (bang === '!') {
    if (!target.startsWith('./')) return null
    const relativePath = target.slice(2)
    return { start, end, text: match, kind: 'image', relativePath, label: baseName(relativePath) }
  }
  // 路径引用生成时 label 与 target 恒等（`[src/a.ts](src/a.ts)` / `[src/](src/)`），不相等就是用户自己写的链接。
  if (label !== target || EXTERNAL_TARGET_PATTERN.test(target)) return null
  const isDirectory = target.endsWith('/')
  const relativePath = target.replace(/\/+$/, '')
  if (!relativePath) return null
  return { start, end, text: match, kind: isDirectory ? 'directory' : 'file', relativePath, label: baseName(relativePath) }
}

/** 扫出正文里的全部引用标识，按位置返回；普通文本、网络链接与形状不符的 Markdown 一律忽略。 */
export function parseInlineRefs(text: string): InlineRefToken[] {
  const tokens: InlineRefToken[] = []
  const pattern = new RegExp(REF_PATTERN)
  let match = pattern.exec(text)
  while (match !== null) {
    const token = toToken(match[0], match.index, match[1] ?? '', match[2] ?? '', match[3] ?? '')
    if (token) tokens.push(token)
    match = pattern.exec(text)
  }
  return tokens
}

/** 标识图标族：只按后缀族分，具体 lucide 图标由组件决定。 */
export type InlineRefIconKey = 'code' | 'data' | 'doc' | 'file' | 'folder' | 'image' | 'style'

const CODE_EXTENSIONS = new Set(['bash', 'c', 'cc', 'cpp', 'cs', 'dart', 'go', 'h', 'hpp', 'java', 'js', 'jsx', 'kt', 'kts', 'lua', 'mjs', 'mts', 'php', 'pl', 'ps1', 'py', 'rb', 'rs', 'sh', 'swift', 'svelte', 'ts', 'tsx', 'vue', 'zsh'])
const STYLE_EXTENSIONS = new Set(['css', 'less', 'sass', 'scss', 'styl'])
const DATA_EXTENSIONS = new Set(['avro', 'cfg', 'conf', 'csv', 'env', 'ini', 'json', 'json5', 'jsonc', 'lock', 'properties', 'toml', 'tsv', 'xml', 'yaml', 'yml'])
const DOC_EXTENSIONS = new Set(['doc', 'docx', 'md', 'markdown', 'mdc', 'mdx', 'pdf', 'rst', 'txt'])
const IMAGE_EXTENSIONS = new Set(['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'tif', 'tiff', 'webp'])

function fileExtension(path: string): string {
  const name = path.split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function inlineRefIconKey(token: InlineRefToken): InlineRefIconKey {
  if (token.kind === 'directory') return 'folder'
  if (token.kind === 'image' || IMAGE_EXTENSIONS.has(fileExtension(token.relativePath))) return 'image'
  const ext = fileExtension(token.relativePath)
  if (CODE_EXTENSIONS.has(ext)) return 'code'
  if (STYLE_EXTENSIONS.has(ext)) return 'style'
  if (DATA_EXTENSIONS.has(ext)) return 'data'
  if (DOC_EXTENSIONS.has(ext)) return 'doc'
  return 'file'
}

/**
 * 标识上显示什么：路径太长，正文里只留「图标 + 末段名」，完整路径交给悬浮 tip；
 * 后缀单独拿出来，好跟着图标一起上色。
 */
export function inlineRefChip(token: InlineRefToken): { name: string; suffix: string } {
  if (token.kind === 'directory') return { name: token.label, suffix: '' }
  const ext = fileExtension(token.relativePath)
  if (!ext) return { name: token.label, suffix: '' }
  return { name: token.label.slice(0, Math.max(0, token.label.length - ext.length - 1)), suffix: `.${ext}` }
}

/** 悬浮和图例里要的完整路径：目录补回尾斜杠，一眼看得出它是目录。 */
export function inlineRefFullPath(token: InlineRefToken): string {
  return token.kind === 'directory' ? `${token.relativePath}/` : token.relativePath
}

/** 配色只用主题里的语义 token，五档足够让相邻标识看得出区别。 */
export const INLINE_REF_COLOR_KEYS = ['azure', 'teal', 'amber', 'violet', 'slate'] as const
export type InlineRefColorKey = (typeof INLINE_REF_COLOR_KEYS)[number]

/** FNV-1a：同一个文件的色号恒定，不做随机数才不会每次渲染跳色。 */
function hashPath(path: string): number {
  let hash = 2166136261
  for (let i = 0; i < path.length; i += 1) {
    hash ^= path.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return Math.abs(hash)
}

/**
 * 按正文顺序给标识配色：先取路径哈希，再和上一枚撞色就往后挪一档，
 * 保证相邻标识不会同色（同一枚文件在正文里多处出现仍可能不同色，这是「不连续」的代价）。
 */
export function inlineRefColorKeys(tokens: readonly InlineRefToken[]): InlineRefColorKey[] {
  const keys: InlineRefColorKey[] = []
  let previous: InlineRefColorKey | null = null
  for (const token of tokens) {
    let index = hashPath(`${token.kind}:${token.relativePath.toLowerCase()}`) % INLINE_REF_COLOR_KEYS.length
    if (INLINE_REF_COLOR_KEYS[index] === previous) index = (index + 1) % INLINE_REF_COLOR_KEYS.length
    previous = INLINE_REF_COLOR_KEYS[index]
    keys.push(previous)
  }
  return keys
}

/**
 * 喂给 AI 的描述：图片引用整段去掉（模型看不到图），路径引用退化成纯路径文字，
 * 剩下的空白按段落收拢，避免出现连续空行。
 */
export function toRequirementPrompt(text: string): string {
  let out = ''
  let cursor = 0
  for (const token of parseInlineRefs(text)) {
    out += text.slice(cursor, token.start)
    if (token.kind !== 'image') out += token.kind === 'directory' ? `${token.relativePath}/` : token.relativePath
    cursor = token.end
  }
  out += text.slice(cursor)
  return out
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
