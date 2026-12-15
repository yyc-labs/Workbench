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
const tokenProviderByLanguage = new Map<string, Monaco.languages.EncodedTokensProvider>()

// 已创建过的全部 registry。语法分片加载失败后需要重建 registry（vscode-textmate 会把失败的
// scope 永久缓存在内部），而旧 registry 里的语法仍被已安装的分词器引用；主题同步必须覆盖所有
// registry，否则新旧分词器在同一主题下会产出不同的颜色下标。
const liveRegistries = new Set<Registry>()
// 最近一次请求的主题与串行化队列：多个 Monaco 宿主并发 setTheme 时保证
// "最后一次请求生效"，不会出现色表写入与 setTheme 交错。
let requestedMonacoTheme: MonacoThemeName = 'vs'
let appliedMonacoTheme: MonacoThemeName | null = null
let textmateThemeSyncChain: Promise<void> = Promise.resolve()
// 主题色表同步失败（典型是首次 onig 启动抖动）后的自愈重试，有上限避免死循环。
const TEXTMATE_THEME_SYNC_RETRY_LIMIT = 2
let themeSyncRetryAttempts = 0
let themeSyncRetryTimer: number | null = null

// 语法分片/onig 加载抖动后的自动重试：有上限，且显式 ensure 带冷却，
// 避免分片真正损坏时每个按键都重新 import 一次。
const TEXTMATE_RETRY_DELAYS_MS = [1200, 4000, 12000] as const
const TEXTMATE_RETRY_COOLDOWN_MS = 30000
const retryTimerByLanguage = new Map<string, number>()
const retryAttemptsByLanguage = new Map<string, number>()
const lastFailureAtByLanguage = new Map<string, number>()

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
    })().catch((error) => {
      // 首次读盘/杀软扫描等瞬时失败不能让整个会话永久失去高亮：失败后清空，
      // 下一次 ensure 重新走一遍 fetch + loadWASM。
      onigasmBootPromise = null
      throw error
    })
  }
  return onigasmBootPromise
}

async function getTextmateRegistry(): Promise<Registry> {
  if (!textmateRegistryPromise) {
    const pending = (async () => {
      await ensureOnigurumaReady()

      const registry = new Registry({
        onigLib: Promise.resolve({
          createOnigScanner(patterns: string[]) {
            return new OnigScanner(patterns)
          },
          createOnigString(text: string) {
            return new OnigString(text)
          },
        }),
        // 重建 registry 时按最近一次请求的主题初始化，避免新分词器用默认浅色色表
        // 去给深色主题产出颜色下标。
        theme: resolveThemeSelection(requestedMonacoTheme).rawTheme,
        // 语法按 scope 懒加载：只有真正被引用到的语法分片才会进内存。
        loadGrammar: (scopeName) => registryData.loadRawGrammar(scopeName),
        getInjections: (scopeName) => registryData.injectionsByTargetScope.get(scopeName),
      })
      liveRegistries.add(registry)
      return registry
    })().catch((error) => {
      textmateRegistryPromise = null
      throw error
    })

    textmateRegistryPromise = pending
  }

  return textmateRegistryPromise
}

function invalidateTextmateRegistry(): void {
  // 不 dispose 旧 registry：已安装的分词器还持有它的语法对象。只清掉引用，
  // 下一次安装会用干净的 registry 重新加载语法分片（vscode-textmate 会永久缓存失败结果）。
  textmateRegistryPromise = null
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
  if (encodedLanguageId <= 0) {
    throw new Error(`language ${languageId} has no encoded id`)
  }

  let grammar: IGrammar | null = null
  try {
    grammar = await tmRegistry.loadGrammarWithConfiguration(descriptor.grammar.scopeName, encodedLanguageId, {
      embeddedLanguages: resolveEmbeddedLanguages(monaco),
    })
  } catch (error) {
    // 失败（含 include 链分片抖动）会让 vscode-textmate 把这个 scope 永久缓存在内部，
    // 必须重建 registry，后续重试才有机会重新加载。
    invalidateTextmateRegistry()
    throw error
  }

  if (!grammar) {
    invalidateTextmateRegistry()
    throw new Error(`grammar unavailable for ${descriptor.grammar.scopeName}`)
  }

  // 并发安装可能在 await 期间已经完成。
  if (tokenProviderDisposableByLanguage.has(languageId)) {
    return
  }

  const provider = buildEncodedProvider(grammar, languageId)
  // Monaco 内置 basic-languages 会为 typescript/javascript/python 等语言注册惰性 Monarch 工厂。
  // 该工厂若在我们 setTokensProvider 之后才 resolve，会用 Monarch 覆盖 TextMate 分词
  // （症状：.ts 变量全黑，.tsx 正常）。registerTokensProviderFactory 会 dispose 旧工厂，
  // 阻止这次迟到的覆盖；随后再同步注册我们的 provider。
  const factoryDisposable = monaco.languages.registerTokensProviderFactory(languageId, { create: () => provider })
  try {
    const disposable = monaco.languages.setTokensProvider(languageId, provider)
    tokenProviderByLanguage.set(languageId, provider)
    tokenProviderDisposableByLanguage.set(languageId, disposable)
  } catch (error) {
    // 半安装状态（只有 factory、没有 provider）会让重试路径错乱，先撤回 factory。
    factoryDisposable.dispose()
    throw error
  }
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
export function syncTextmateTheme(monaco: typeof Monaco, monacoTheme: MonacoThemeName): Promise<void> {
  // 多个宿主（代码页 / 只读查看器 / diff 页）会并发切换主题：记录最新请求并串行执行，
  // 保证队列里最后一次请求生效，不会出现「A 的色表写入 vs B 的 setTheme」交错。
  requestedMonacoTheme = monacoTheme
  const run = () => applyTextmateTheme(monaco)
  textmateThemeSyncChain = textmateThemeSyncChain.then(run, run)
  return textmateThemeSyncChain
}

async function applyTextmateTheme(monaco: typeof Monaco): Promise<void> {
  // 取执行时刻的最新主题，排队中的旧请求不覆盖新主题。
  const targetTheme = requestedMonacoTheme
  const { base, rawTheme } = resolveThemeSelection(targetTheme)

  try {
    const tmRegistry = await getTextmateRegistry()
    // 旧 registry 里的语法仍被已安装的分词器引用，主题必须同步到所有存活 registry。
    for (const liveRegistry of liveRegistries) {
      liveRegistry.setTheme(rawTheme)
    }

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

    monaco.editor.defineTheme(targetTheme, {
      base,
      inherit: true,
      rules: [],
      colors: {},
      encodedTokensColors: encodedTokensColors as unknown as string[],
    })
    // defineTheme 之后再 setTheme：保证激活主题一定对应刚写入的色表，
    // 不会出现「主题已切、色表还是上一版」的错位窗口。
    monaco.editor.setTheme(targetTheme)
    appliedMonacoTheme = targetTheme
    themeSyncRetryAttempts = 0

    retokenizeTextmateModels(monaco)
  } catch (error) {
    // 色表写入失败时 registry 已经换了主题，继续补色只会输出错位色号：
    // 关掉补色并记录，等下一次主题同步或语法重装恢复。
    identifierVariableColorIndex = -1
    identifierDefaultColorIndexes = new Set()
    console.warn('[textmate] failed to sync theme:', error)
    scheduleThemeSyncRetry(monaco)
  }
}

function scheduleThemeSyncRetry(monaco: typeof Monaco): void {
  if (themeSyncRetryAttempts >= TEXTMATE_THEME_SYNC_RETRY_LIMIT || themeSyncRetryTimer != null) return
  themeSyncRetryAttempts += 1
  themeSyncRetryTimer = window.setTimeout(() => {
    themeSyncRetryTimer = null
    if (appliedMonacoTheme !== requestedMonacoTheme) {
      void syncTextmateTheme(monaco, requestedMonacoTheme)
    }
  }, 2000 * themeSyncRetryAttempts)
}

/**
 * 主题切换后 encoded token 里的颜色下标仍属于旧色表，需要让 TextMate 模型重新分词。
 * 优先用 Monaco 内部的 resetTokenization；该私有入口不可用时回退为重新注册 provider。
 */
function retokenizeTextmateModels(monaco: typeof Monaco): void {
  const fallbackLanguages = new Set<string>()

  for (const model of monaco.editor.getModels()) {
    const languageId = model.getLanguageId()
    if (!isTextmateManagedLanguage(languageId)) continue
    const tokenizationPart = (
      model as unknown as {
        tokenization?: { resetTokenization?: () => void }
      }
    ).tokenization
    if (typeof tokenizationPart?.resetTokenization === 'function') {
      tokenizationPart.resetTokenization()
    } else {
      fallbackLanguages.add(languageId)
    }
  }

  for (const languageId of fallbackLanguages) {
    const provider = tokenProviderByLanguage.get(languageId)
    if (!provider) continue
    const nextDisposable = monaco.languages.setTokensProvider(languageId, provider)
    // 旧 disposable 在新注册覆盖后 dispose 是 no-op（内部按引用比对），可安全清理。
    tokenProviderDisposableByLanguage.get(languageId)?.dispose()
    tokenProviderDisposableByLanguage.set(languageId, nextDisposable)
  }
}

/** 该语言是否已挂上 TextMate 分词器；无对应语法的语言视为「无需安装」。 */
export function isTextmateLanguageInstalled(languageId: string): boolean {
  if (!languageId) return false
  if (!isTextmateManagedLanguage(languageId)) return true
  return tokenProviderDisposableByLanguage.has(languageId)
}

function clearLanguageRetry(languageId: string): void {
  const timer = retryTimerByLanguage.get(languageId)
  if (timer != null) {
    window.clearTimeout(timer)
    retryTimerByLanguage.delete(languageId)
  }
  retryAttemptsByLanguage.delete(languageId)
  lastFailureAtByLanguage.delete(languageId)
}

/**
 * 语法分片 / onig 加载是懒加载的一次性动作，失败后没人再触发就会一直纯文本（tsx 等
 * 没有 Monaco 内置兜底的语言直接全黑）。这里做有上限的延时重试，保住「打开后无需操作
 * 自动恢复」；超过上限后交给调用方的显式 ensure（带冷却）继续兜底。
 */
function scheduleLanguageRetry(monaco: typeof Monaco, languageId: string): void {
  lastFailureAtByLanguage.set(languageId, Date.now())
  if (retryTimerByLanguage.has(languageId)) return

  const attempt = retryAttemptsByLanguage.get(languageId) ?? 0
  if (attempt >= TEXTMATE_RETRY_DELAYS_MS.length) {
    retryAttemptsByLanguage.delete(languageId)
    return
  }

  retryAttemptsByLanguage.set(languageId, attempt + 1)
  const timer = window.setTimeout(() => {
    retryTimerByLanguage.delete(languageId)
    void ensureTextmateForLanguage(monaco, languageId, { force: true })
  }, TEXTMATE_RETRY_DELAYS_MS[attempt])
  retryTimerByLanguage.set(languageId, timer)
}

export async function ensureTextmateForLanguage(monaco: typeof Monaco, languageId: string, options?: { force?: boolean }): Promise<void> {
  if (!languageId) return
  if (!isTextmateManagedLanguage(languageId)) return
  if (tokenProviderDisposableByLanguage.has(languageId)) {
    clearLanguageRetry(languageId)
    return
  }
  if (!options?.force) {
    // 显式 ensure（切文件 / 编辑）在冷却期内不重复尝试，避免损坏分片被每个按键重拉。
    const failedAt = lastFailureAtByLanguage.get(languageId)
    if (failedAt != null && Date.now() - failedAt < TEXTMATE_RETRY_COOLDOWN_MS) return
  }

  const existingPromise = installStateByLanguage.get(languageId)
  if (existingPromise) {
    await existingPromise
    return
  }

  const installPromise = installLanguageTokenizer(monaco, languageId)
    .then(() => {
      clearLanguageRetry(languageId)
      // 分词器就绪后核对主题色表：onig/语法在首次主题同步时失败的话，
      // 这里补一次同步，避免分词色号对着 Monaco 内置色表渲染（整篇一色）。
      if (appliedMonacoTheme !== requestedMonacoTheme) {
        void syncTextmateTheme(monaco, requestedMonacoTheme)
      }
    })
    .catch((error) => {
      console.warn(`[textmate] failed to install grammar for ${languageId}:`, error)
      scheduleLanguageRetry(monaco, languageId)
    })
    .finally(() => {
      installStateByLanguage.delete(languageId)
    })

  installStateByLanguage.set(languageId, installPromise)
  await installPromise
}
