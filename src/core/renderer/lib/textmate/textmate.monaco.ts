import type * as Monaco from 'monaco-editor'
import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma'
import { type IGrammar, INITIAL, type IRawTheme, Registry, type StateStack } from 'vscode-textmate'
import type { MonacoThemeName } from '../monacoEnvironment'
import { recolorIdentifierTokens, shouldRecolorIdentifiers } from './textmate.identifierRecolor'
import { buildTextmateRegistry, resolveTextmateLanguage } from './textmate.registry'

const registryData = buildTextmateRegistry()
const onigWasmPath = './assets/onig.wasm'

let onigasmBootPromise: Promise<void> | null = null
let textmateRegistryPromise: Promise<Registry> | null = null

const installStateByLanguage = new Map<string, Promise<void>>()
const languageConfigDisposableById = new Map<string, Monaco.IDisposable>()
const tokenProviderDisposableByLanguage = new Map<string, Monaco.IDisposable>()

let allLanguagesRegistered = false
let embeddedLanguagesByScope: Record<string, number> | null = null

// 标识符补色：主题色表（encodedTokensColors）里变量色与默认前景色的下标，
// 由 syncTextmateTheme 在每次切主题时刷新；-1 表示当前主题缺少变量色规则，跳过补色。
let identifierVariableColorIndex = -1
let identifierDefaultColorIndexes: ReadonlySet<number> = new Set()

function ensureLanguageRegistered(monaco: typeof Monaco, languageId: string): void {
  if (!languageId) return

  const exists = monaco.languages.getLanguages().some((language) => language.id === languageId)
  if (!exists) {
    monaco.languages.register({ id: languageId })
  }
}

/**
 * 注册清单里全部语言 id：内嵌语法映射依赖 `getEncodedLanguageId`，未注册的 id 拿不到编码值。
 * Monaco 没有内置 id 的语言（如 vue / toml / tsx）在这里补注册，随后由 TextMate 接管分词。
 */
function ensureAllLanguagesRegistered(monaco: typeof Monaco): void {
  if (allLanguagesRegistered) return
  allLanguagesRegistered = true

  for (const descriptor of registryData.languageById.values()) {
    ensureLanguageRegistered(monaco, descriptor.languageId)
  }
}

function resolveEmbeddedLanguages(monaco: typeof Monaco): Record<string, number> {
  if (embeddedLanguagesByScope) return embeddedLanguagesByScope

  ensureAllLanguagesRegistered(monaco)

  const result: Record<string, number> = {}
  for (const descriptor of registryData.languageById.values()) {
    const encoded = monaco.languages.getEncodedLanguageId(descriptor.languageId)
    if (encoded > 0) {
      result[descriptor.grammar.scopeName] = encoded
    }
  }

  embeddedLanguagesByScope = result
  return result
}

function ensureOnigurumaReady(): Promise<void> {
  if (!onigasmBootPromise) {
    onigasmBootPromise = (async () => {
      const onigWasmUrl = new globalThis.URL(onigWasmPath, document.baseURI).href
      const response = await fetch(onigWasmUrl)
      if (!response.ok) {
        throw new Error(`Failed to load onig.wasm: ${response.status}`)
      }
      // Use ArrayBuffer mode to avoid CSP blocking instantiateStreaming in stricter environments.
      const wasmData = await response.arrayBuffer()
      await loadWASM(wasmData)
    })()
  }
  return onigasmBootPromise
}

async function getTextmateRegistry(): Promise<Registry> {
  if (!textmateRegistryPromise) {
    textmateRegistryPromise = (async () => {
      await ensureOnigurumaReady()

      return new Registry({
        onigLib: Promise.resolve({
          createOnigScanner(patterns: string[]) {
            return new OnigScanner(patterns)
          },
          createOnigString(text: string) {
            return new OnigString(text)
          },
        }),
        theme: registryData.themes.light,
        // 语法按 scope 懒加载：只有真正被引用到的语法分片才会进内存。
        loadGrammar: (scopeName) => registryData.loadRawGrammar(scopeName),
        getInjections: (scopeName) => registryData.injectionsByTargetScope.get(scopeName),
      })
    })()
  }

  return textmateRegistryPromise
}

function installLanguageConfiguration(monaco: typeof Monaco, languageId: string): void {
  ensureLanguageRegistered(monaco, languageId)

  const existing = languageConfigDisposableById.get(languageId)
  if (existing) return

  const configuration = registryData.languageConfigurationById.get(languageId)
  if (!configuration) return

  const disposable = monaco.languages.setLanguageConfiguration(languageId, configuration)
  languageConfigDisposableById.set(languageId, disposable)
}

function buildEncodedProvider(grammar: IGrammar, languageId: string): Monaco.languages.EncodedTokensProvider {
  const recolorIdentifiers = shouldRecolorIdentifiers(languageId)
  return {
    getInitialState() {
      return INITIAL
    },
    tokenizeEncoded(line: string, state: Monaco.languages.IState): Monaco.languages.IEncodedLineTokens {
      const tmState = state as unknown as StateStack
      const result = grammar.tokenizeLine2(line, tmState)
      // 语法没覆盖到的普通标识符默认是前景色，补成主题变量色，近似 VS Code 的语义高亮。
      const tokens = recolorIdentifiers ? recolorIdentifierTokens(line, result.tokens, identifierVariableColorIndex, identifierDefaultColorIndexes) : result.tokens
      return {
        tokens,
        endState: result.ruleStack as unknown as Monaco.languages.IState,
      }
    },
  }
}

async function installLanguageTokenizer(monaco: typeof Monaco, languageId: string): Promise<void> {
  const descriptor = resolveTextmateLanguage(languageId, registryData)
  if (!descriptor) return

  ensureLanguageRegistered(monaco, languageId)
  installLanguageConfiguration(monaco, languageId)

  if (tokenProviderDisposableByLanguage.has(languageId)) {
    return
  }

  const tmRegistry = await getTextmateRegistry()
  const encodedLanguageId = monaco.languages.getEncodedLanguageId(languageId)
  if (encodedLanguageId <= 0) return

  const grammar = await tmRegistry.loadGrammarWithConfiguration(descriptor.grammar.scopeName, encodedLanguageId, {
    embeddedLanguages: resolveEmbeddedLanguages(monaco),
  })

  if (!grammar) return

  const provider = buildEncodedProvider(grammar, languageId)
  // Monaco 内置 basic-languages 会为 typescript/javascript/python 等语言注册惰性 Monarch 工厂。
  // 该工厂若在我们 setTokensProvider 之后才 resolve，会用 Monarch 覆盖 TextMate 分词
  // （症状：.ts 变量全黑，.tsx 正常）。registerTokensProviderFactory 会 dispose 旧工厂，
  // 阻止这次迟到的覆盖；随后再同步注册我们的 provider。
  monaco.languages.registerTokensProviderFactory(languageId, { create: () => provider })
  const disposable = monaco.languages.setTokensProvider(languageId, provider)
  tokenProviderDisposableByLanguage.set(languageId, disposable)
}

function resolveThemeSelection(monacoTheme: MonacoThemeName): { base: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light'; rawTheme: IRawTheme } {
  if (monacoTheme === 'vs-dark' || monacoTheme === 'hc-black') {
    return { base: monacoTheme, rawTheme: registryData.themes.dark }
  }
  if (monacoTheme === 'hc-light') {
    return { base: monacoTheme, rawTheme: registryData.themes.light }
  }
  return { base: 'vs', rawTheme: registryData.themes.light }
}

function isTextmateManagedLanguage(languageId: string): boolean {
  return resolveTextmateLanguage(languageId, registryData) !== null
}

/**
 * 从当前主题的色表里定位"变量色"和"默认前景色"的下标，供标识符补色使用。
 * 找不到变量色（自定义主题没有 variable 规则）时返回 -1，补色自动跳过。
 */
function resolveIdentifierRecolorState(base: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light', colors: (string | null)[]): { variableIndex: number; defaultIndexes: ReadonlySet<number> } {
  const isLight = base === 'vs' || base === 'hc-light'
  const variableForeground = isLight ? '#001080' : '#9cdcfe'
  // 色表第 1 位固定是 registry 的默认前景色（normalizeRawTheme 已把主题
  // colors.editor.foreground 注入为默认 settings）。按它反查而不是按主题名硬编码，
  // 否则深色主题的默认文字会落在 #000000 上、补色永远匹配不到。
  const defaultForeground = (colors[1] ?? '').toLowerCase()

  const defaultIndexes = new Set<number>([0, 1])
  let variableIndex = -1
  for (let i = 0; i < colors.length; i++) {
    const color = colors[i]
    if (!color) continue
    const normalized = color.toLowerCase()
    if (defaultForeground && normalized === defaultForeground) defaultIndexes.add(i)
    if (variableIndex < 0 && normalized === variableForeground) variableIndex = i
  }
  return { variableIndex, defaultIndexes }
}

/**
 * Encoded tokens carry a foreground color index (not a color), so the color
 * map of the active Monaco theme must match the TextMate registry's color map
 * position by position. Monaco's builtin "vs" / "vs-dark" maps are built from
 * their own lexicographically sorted rules and do not align with TextMate
 * indices at all — that mismatch is what rendered keywords like `interface`
 * in a random color (e.g. red via `.mtk4`).
 *
 * Redefining the theme under the builtin name keeps every existing
 * `setTheme('vs' | 'vs-dark')` call site working while aligning the maps.
 * Monarch-tokenized languages still work because their rule colors are
 * appended after the mirrored TextMate prefix.
 */
export async function syncTextmateTheme(monaco: typeof Monaco, monacoTheme: MonacoThemeName): Promise<void> {
  const { base, rawTheme } = resolveThemeSelection(monacoTheme)

  try {
    const tmRegistry = await getTextmateRegistry()
    tmRegistry.setTheme(rawTheme)

    // getColorMap() returns a sparse array (index 0 is a hole). Array.map
    // skips holes, so the hole must be filled explicitly — Monaco's internal
    // for...of iteration would otherwise pass `undefined` into ColorMap.getId
    // and crash the theme resolution.
    const rawColorMap = tmRegistry.getColorMap()
    const encodedTokensColors: (string | null)[] = new Array(rawColorMap.length)
    for (let i = 0; i < rawColorMap.length; i++) {
      encodedTokensColors[i] = rawColorMap[i] ?? null
    }

    const recolorState = resolveIdentifierRecolorState(base, encodedTokensColors)
    identifierVariableColorIndex = recolorState.variableIndex
    identifierDefaultColorIndexes = recolorState.defaultIndexes

    monaco.editor.defineTheme(monacoTheme, {
      base,
      inherit: true,
      rules: [],
      colors: {},
      encodedTokensColors: encodedTokensColors as unknown as string[],
    })

    // Encoded token metadata keeps the old color indices after a theme switch;
    // re-tokenize TextMate-managed models so indices match the new color map.
    for (const model of monaco.editor.getModels()) {
      if (!isTextmateManagedLanguage(model.getLanguageId())) continue
      const tokenizationPart = (
        model as unknown as {
          tokenization?: { resetTokenization?: () => void }
        }
      ).tokenization
      tokenizationPart?.resetTokenization?.()
    }
  } catch (error) {
    console.warn('[textmate] failed to sync theme:', error)
  }
}

export async function ensureTextmateForLanguage(monaco: typeof Monaco, languageId: string): Promise<void> {
  if (!languageId) return

  const existingPromise = installStateByLanguage.get(languageId)
  if (existingPromise) {
    await existingPromise
    return
  }

  const installPromise = installLanguageTokenizer(monaco, languageId)
    .catch((error) => {
      console.warn(`[textmate] failed to install grammar for ${languageId}:`, error)
    })
    .finally(() => {
      installStateByLanguage.delete(languageId)
    })

  installStateByLanguage.set(languageId, installPromise)
  await installPromise
}
