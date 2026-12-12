import type * as Monaco from 'monaco-editor'

let reactLanguagesReady = false

/**
 * .tsx / .jsx 需要独立语言 id 才能挂上带 JSX 的 TextMate 语法，但 Monaco 的 TS 语言服务
 * 只注册在 typescript / javascript 两个 id 上。这里给 react id 补挂同一套服务，
 * 保住补全、语法诊断、跳转定义等能力，避免「高亮变好了、IntelliSense 没了」。
 */
export function ensureMonacoReactLanguages(monaco: typeof Monaco): void {
  if (reactLanguagesReady) return
  reactLanguagesReady = true

  const existingIds = new Set(monaco.languages.getLanguages().map((language) => language.id))
  if (!existingIds.has('typescriptreact')) {
    monaco.languages.register({ id: 'typescriptreact', extensions: ['.tsx'] })
  }
  if (!existingIds.has('javascriptreact')) {
    monaco.languages.register({ id: 'javascriptreact', extensions: ['.jsx'] })
  }

  // Monaco 0.55 起 languages.typescript 在类型层废弃，TS 语言服务改由顶层 typescript 命名空间导出。
  const ts = monaco.typescript
  // 与 Monaco 内置 contribution 一致按需加载 tsMode，避免把语言服务抬进首屏包。
  monaco.languages.onLanguage('typescriptreact', () => {
    void import('monaco-editor/esm/vs/language/typescript/tsMode.js').then(({ setupTypeScript }) => setupTypeScript(ts.typescriptDefaults))
  })
  monaco.languages.onLanguage('javascriptreact', () => {
    void import('monaco-editor/esm/vs/language/typescript/tsMode.js').then(({ setupJavaScript }) => setupJavaScript(ts.javascriptDefaults))
  })
}
