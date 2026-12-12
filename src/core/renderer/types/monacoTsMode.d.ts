declare module 'monaco-editor/esm/vs/language/typescript/tsMode.js' {
  import type * as MonacoApi from 'monaco-editor'

  export function setupTypeScript(defaults: MonacoApi.typescript.LanguageServiceDefaults): void
  export function setupJavaScript(defaults: MonacoApi.typescript.LanguageServiceDefaults): void
}
