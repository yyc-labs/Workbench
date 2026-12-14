import type { languages } from 'monaco-editor'
import type { IRawGrammar, IRawTheme } from 'vscode-textmate'
import javascriptLanguageConfig from './language-configs/javascript.language-configuration.json'
import jsonLanguageConfig from './language-configs/json.language-configuration.json'
import markdownLanguageConfig from './language-configs/markdown.language-configuration.json'
import typescriptLanguageConfig from './language-configs/typescript.language-configuration.json'

import vueLanguageConfig from './language-configs/vue.language-configuration.json'
import { resolveTextmateLanguageId } from './textmate.languageIds'
import darkPlusTheme from './themes/dark-plus.theme.json'
import lightPlusTheme from './themes/light-plus.theme.json'
import { TEXTMATE_GRAMMAR_LOADERS, TEXTMATE_GRAMMARS, TEXTMATE_INJECTIONS, type TextmateGrammarMeta } from './tm-grammars.manifest'

export interface TextmateLanguageDescriptor {
  languageId: string
  grammar: TextmateGrammarMeta
}

export interface TextmateRegistryData {
  /** 全部语法（含注入型），供按 scope 懒加载。 */
  grammars: TextmateGrammarMeta[]
  injectionsByTargetScope: Map<string, string[]>
  languageById: Map<string, TextmateLanguageDescriptor>
  languageConfigurationById: Map<string, languages.LanguageConfiguration>
  themes: {
    light: IRawTheme
    dark: IRawTheme
  }
  loadRawGrammar: (scopeName: string) => Promise<IRawGrammar | null>
}

function normalizeLanguageConfig(value: unknown): languages.LanguageConfiguration {
  return value as languages.LanguageConfiguration
}

function normalizeRawGrammar(scopeName: string, value: unknown): IRawGrammar {
  const raw = value as Record<string, unknown>
  return {
    ...raw,
    scopeName,
  } as unknown as IRawGrammar
}

function normalizeRawTheme(value: unknown): IRawTheme {
  const raw = value as { name?: string; tokenColors?: unknown; colors?: Record<string, string> }
  const tokenColors = Array.isArray(raw.tokenColors) ? raw.tokenColors : []
  const foreground = raw.colors?.['editor.foreground']
  const background = raw.colors?.['editor.background']
  // VS Code 主题把默认前景/背景放在 colors 里，tokenColors 本身没有空 scope 的默认规则；
  // 而 vscode-textmate 不读 colors，缺省会退回 #000000/#FFFFFF（深色主题下正文与标点变黑）。
  // 显式注入一条空 scope 的默认 settings，色表第一个色位就是主题的默认前景色。
  const defaults = foreground || background ? [{ scope: '', settings: { ...(foreground ? { foreground } : {}), ...(background ? { background } : {}) } }] : []
  return {
    name: raw.name,
    settings: [...defaults, ...tokenColors] as IRawTheme['settings'],
  }
}

function buildInjectionsByTargetScope(grammars: TextmateGrammarMeta[]): Map<string, string[]> {
  const scopeByGrammarName = new Map(grammars.map((grammar) => [grammar.name, grammar.scopeName]))
  const injectionsByTargetScope = new Map<string, string[]>()

  for (const injection of TEXTMATE_INJECTIONS) {
    // 优先用元数据里的 injectTo（scope 列表）；缺省时按 embeddedIn 的语言名反查目标 scope。
    const targets = injection.injectTo ?? (injection.embeddedIn ?? []).map((name) => scopeByGrammarName.get(name)).filter((scope): scope is string => Boolean(scope))

    for (const targetScope of targets) {
      if (!targetScope) continue
      const current = injectionsByTargetScope.get(targetScope) ?? []
      if (!current.includes(injection.scopeName)) {
        current.push(injection.scopeName)
      }
      injectionsByTargetScope.set(targetScope, current)
    }
  }

  return injectionsByTargetScope
}

export function buildTextmateRegistry(): TextmateRegistryData {
  const grammars = [...TEXTMATE_GRAMMARS, ...TEXTMATE_INJECTIONS]
  const grammarByScope = new Map(grammars.map((grammar) => [grammar.scopeName, grammar]))
  const rawGrammarCache = new Map<string, Promise<IRawGrammar | null>>()

  const loadRawGrammar = (scopeName: string): Promise<IRawGrammar | null> => {
    const cached = rawGrammarCache.get(scopeName)
    if (cached) return cached

    const meta = grammarByScope.get(scopeName)
    const loader = meta ? TEXTMATE_GRAMMAR_LOADERS[meta.name] : undefined
    const pending = (async () => {
      if (!meta || !loader) return null
      try {
        const loaded = (await loader()) as { default?: unknown }
        const raw = loaded && typeof loaded === 'object' && 'default' in loaded ? loaded.default : loaded
        return normalizeRawGrammar(scopeName, raw)
      } catch (error) {
        // 语法分片加载失败时不缓存失败结果，允许下次打开文件重试。
        rawGrammarCache.delete(scopeName)
        console.warn(`[textmate] failed to load grammar ${scopeName}:`, error)
        return null
      }
    })()

    rawGrammarCache.set(scopeName, pending)
    return pending
  }

  const languageById = new Map<string, TextmateLanguageDescriptor>()
  for (const grammar of TEXTMATE_GRAMMARS) {
    const languageId = resolveTextmateLanguageId(grammar.name)
    languageById.set(languageId, { languageId, grammar })
  }
  // 别名只填空位，避免遮蔽同名的真实语法。
  for (const grammar of TEXTMATE_GRAMMARS) {
    const descriptor = languageById.get(resolveTextmateLanguageId(grammar.name))
    if (!descriptor) continue
    for (const alias of grammar.aliases ?? []) {
      if (!languageById.has(alias)) {
        languageById.set(alias, descriptor)
      }
    }
  }

  const languageConfigurationById = new Map<string, languages.LanguageConfiguration>()
  languageConfigurationById.set('vue', normalizeLanguageConfig(vueLanguageConfig))
  languageConfigurationById.set('markdown', normalizeLanguageConfig(markdownLanguageConfig))
  languageConfigurationById.set('typescript', normalizeLanguageConfig(typescriptLanguageConfig))
  languageConfigurationById.set('javascript', normalizeLanguageConfig(javascriptLanguageConfig))
  languageConfigurationById.set('json', normalizeLanguageConfig(jsonLanguageConfig))

  // Reuse same defaults for monaco sibling ids where practical.
  languageConfigurationById.set('typescriptreact', normalizeLanguageConfig(typescriptLanguageConfig))
  languageConfigurationById.set('javascriptreact', normalizeLanguageConfig(javascriptLanguageConfig))
  languageConfigurationById.set('jsonc', normalizeLanguageConfig(jsonLanguageConfig))
  languageConfigurationById.set('json5', normalizeLanguageConfig(jsonLanguageConfig))

  return {
    grammars,
    injectionsByTargetScope: buildInjectionsByTargetScope(TEXTMATE_GRAMMARS),
    languageById,
    languageConfigurationById,
    themes: {
      light: normalizeRawTheme(lightPlusTheme),
      dark: normalizeRawTheme(darkPlusTheme),
    },
    loadRawGrammar,
  }
}

export function resolveTextmateLanguage(languageId: string, registry: TextmateRegistryData): TextmateLanguageDescriptor | null {
  return registry.languageById.get(languageId) ?? null
}
