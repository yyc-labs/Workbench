/**
 * 会被 rg 当成正则语法、只有 `regex=true` 才有语义的字符。
 *
 * search_text 的 description（specs.ts）和「纯文本 0 命中」提示共用这一份清单：
 * 两边各写一份就会漂移（文案只列了 7 个，判定却覆盖 13 个），模型照着文案仍会被坑。
 */
export const REGEX_METACHARACTER_CHARS = ['|', '(', ')', '[', ']', '{', '}', '*', '+', '?', '^', '$', '\\'] as const

/** 字符类里只需转义 `\ ] ^`（`^` 只在开头有意义，转义后也安全）。 */
function escapeForCharacterClass(char: string): string {
  return /[\\^\]]/.test(char) ? `\\${char}` : char
}

const REGEX_METACHARACTER_PATTERN = new RegExp(`[${REGEX_METACHARACTER_CHARS.map(escapeForCharacterClass).join('')}]`)

/** 纯文本匹配下这些字符只会按字面找，命中 0 条时值得提示模型改用 regex=true。 */
export function hasRegexMetacharacters(query: string): boolean {
  return REGEX_METACHARACTER_PATTERN.test(query)
}
