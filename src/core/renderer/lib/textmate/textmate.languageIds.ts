import { TEXTMATE_GRAMMARS } from './tm-grammars.manifest'

/**
 * tm-grammars 语法名 → Monaco 语言 id。
 * 只列与 Monaco 内置 id 不一致、或需要独立 id 才能拿到专用语法的条目；
 * 其余语法直接用语法名作为语言 id（Monaco 没有时现场注册）。
 */
const LANGUAGE_ID_BY_GRAMMAR_NAME: Record<string, string> = {
  shellscript: 'shell',
  docker: 'dockerfile',
  jsx: 'javascriptreact',
  tsx: 'typescriptreact',
}

export function resolveTextmateLanguageId(grammarName: string): string {
  return LANGUAGE_ID_BY_GRAMMAR_NAME[grammarName] ?? grammarName
}

/** 清单里可用的全部语言 id（含语法别名），供语言推断表做对齐校验。 */
export function collectTextmateLanguageIds(): Set<string> {
  const ids = new Set<string>()
  for (const grammar of TEXTMATE_GRAMMARS) {
    ids.add(resolveTextmateLanguageId(grammar.name))
    for (const alias of grammar.aliases ?? []) {
      ids.add(alias)
    }
  }
  return ids
}
