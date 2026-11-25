// Ctrl+点击跨文件定义的回退解析：不启用全量 TS 语言服务，只为「相对路径 import」
// 建立本地标识符 → 导入来源映射，再按导出名在目标文件中定位声明行。

import { resolveImportCandidatePaths } from './code.importLink'

export interface RelativeImportBinding {
  /** 相对模块说明符，例如 ./foo、../bar/baz。 */
  importPath: string
  /** 目标文件中的导出名：具名导入为原导出名，默认导入为 'default'，命名空间导入为 '*'。 */
  importedName: string
  /** 本地使用的标识符（别名导入时为 as 后的名字）。 */
  localName: string
}

export interface SymbolPosition {
  lineNumber: number
  column: number
}

// 仅匹配语句开头的 import，且要求模块说明符是相对路径；`import(`、`import.meta` 天然不命中。
// 导入子句不允许跨到以语句关键字开头的行（tempered token），否则裸包名 import 匹配失败后
// 会回溯跨过后续语句，把别的 import / re-export 绑定误挂到前一条语句上。
const IMPORT_STATEMENT_PATTERN = /(^|\n)[ \t]*import(?![.\w])\s+(type\s+)?((?:(?!\n[ \t]*(?:import|export|const|let|var|function|class|interface|enum)\b)[\s\S])*?)\s+from\s*(['"])(\.\.?\/[^'"\n]+)\4/g

const IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/

function parseImportClause(clause: string, importPath: string, bindings: Map<string, RelativeImportBinding>): void {
  let rest = clause.trim()
  if (!rest) return

  // 命名空间导入：`* as NS`（可能跟在默认导入后，形如 `Default, * as NS`）。
  const namespaceMatch = /(?:^|,)\s*\*\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(rest)
  if (namespaceMatch) {
    const localName = namespaceMatch[1]
    bindings.set(localName, { importPath, importedName: '*', localName })
    rest = rest.slice(0, namespaceMatch.index)
  }

  const namedStart = rest.indexOf('{')
  const namedEnd = rest.lastIndexOf('}')
  const defaultPart = (namedStart >= 0 ? rest.slice(0, namedStart) : rest).replace(/,\s*$/, '').trim()
  if (defaultPart && IDENTIFIER_PATTERN.test(defaultPart)) {
    bindings.set(defaultPart, { importPath, importedName: 'default', localName: defaultPart })
  }

  if (namedStart < 0 || namedEnd <= namedStart) return
  const namedContent = rest.slice(namedStart + 1, namedEnd)
  for (const rawItem of namedContent.split(',')) {
    // `import { type X }` 的内联 type 修饰不影响绑定名。
    const item = rawItem.replace(/^\s*type\s+/, '').trim()
    if (!item) continue
    const aliasMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(item)
    if (aliasMatch) {
      bindings.set(aliasMatch[2], { importPath, importedName: aliasMatch[1], localName: aliasMatch[2] })
      continue
    }
    if (IDENTIFIER_PATTERN.test(item)) {
      bindings.set(item, { importPath, importedName: item, localName: item })
    }
  }
}

/** 收集源码中所有相对路径 import 的本地标识符绑定（同名多次导入时后者覆盖前者）。 */
export function collectRelativeImportBindings(sourceText: string): Map<string, RelativeImportBinding> {
  const bindings = new Map<string, RelativeImportBinding>()
  IMPORT_STATEMENT_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = IMPORT_STATEMENT_PATTERN.exec(sourceText)) !== null) {
    const importPath = match[5]
    const clause = match[3]
    if (!importPath || clause == null) continue
    parseImportClause(clause, importPath, bindings)
  }
  return bindings
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function indexToPosition(text: string, index: number): SymbolPosition {
  let lineNumber = 1
  let column = 1
  const limit = Math.min(Math.max(0, index), text.length)
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lineNumber += 1
      column = 1
    } else {
      column += 1
    }
  }
  return { lineNumber, column }
}

function matchToPosition(text: string, match: RegExpExecArray, symbol: string): SymbolPosition {
  const symbolOffset = match[0].lastIndexOf(symbol)
  return indexToPosition(text, match.index + Math.max(0, symbolOffset))
}

/**
 * 在目标文件文本中定位导出符号的声明位置。
 * 优先匹配 export 声明，其次匹配文件内声明，最后回退到首个非注释出现处；全部找不到返回 null。
 */
export function findImportedSymbolPosition(targetText: string, importedName: string): SymbolPosition | null {
  if (importedName === '*') return { lineNumber: 1, column: 1 }
  if (importedName === 'default') {
    const defaultMatch = /(^|\n)[ \t]*export\s+default\b/.exec(targetText)
    return defaultMatch ? matchToPosition(targetText, defaultMatch, 'default') : null
  }

  const symbol = escapeRegExp(importedName)
  const declarationPatterns = [
    new RegExp(`\\bexport\\s+(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${symbol}\\b`),
    new RegExp(`\\bexport\\s+default\\s+(?:async\\s+)?function\\s*\\*?\\s*${symbol}\\b`),
    new RegExp(`\\bexport\\s+default\\s+(?:abstract\\s+)?class\\s+${symbol}\\b`),
    new RegExp(`\\bexport\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:const|let|var|class|interface|type|enum)\\s+${symbol}\\b`),
    new RegExp(`\\bexport\\s+(?:const|let|var)\\s*\\{[^}]*\\b${symbol}\\b[^}]*\\}`),
    new RegExp(`\\bexport\\s*\\{[^}]*\\b${symbol}\\b[^}]*\\}`),
    new RegExp(`(?:^|\\n)[ \\t]*(?:declare\\s+)?(?:async\\s+)?(?:function\\s*\\*?|const|let|var|class|interface|type|enum)\\s+${symbol}\\b`),
  ]
  for (const pattern of declarationPatterns) {
    const declarationMatch = pattern.exec(targetText)
    if (declarationMatch) return matchToPosition(targetText, declarationMatch, importedName)
  }

  const occurrencePattern = new RegExp(`\\b${symbol}\\b`, 'g')
  let occurrence: RegExpExecArray | null
  while ((occurrence = occurrencePattern.exec(targetText)) !== null) {
    const lineStart = targetText.lastIndexOf('\n', occurrence.index - 1) + 1
    const linePrefix = targetText.slice(lineStart, occurrence.index)
    if (/^\s*(\/\/|\/\*|\*)/.test(linePrefix)) continue
    return indexToPosition(targetText, occurrence.index)
  }
  return null
}

export interface RelativeImportDefinitionTarget {
  /** 目标文件的项目内相对路径（已命中真实存在的候选）。 */
  relativePath: string
  lineNumber: number
  column: number
}

export interface ResolveRelativeImportDefinitionOptions {
  binding: RelativeImportBinding
  /** 当前文件的项目内相对路径，用于解析相对模块说明符。 */
  currentFilePath: string
  /** 探测候选路径是否存在：不存在时应抛出（与主进程 statProjectFile 语义一致）。 */
  statFile: (relativePath: string) => Promise<unknown>
  /** 读取目标文件文本；非文本文件返回 null 时回退到目标文件第 1 行。 */
  readTextFile: (relativePath: string) => Promise<string | null>
}

/**
 * 把「相对导入标识符」解析为目标文件中的声明位置。
 * 目标文件不需要预先加载为 Monaco Model，全部走文件系统探测 + 文本匹配。
 */
export async function resolveRelativeImportDefinition(options: ResolveRelativeImportDefinitionOptions): Promise<RelativeImportDefinitionTarget | null> {
  const { binding, currentFilePath, statFile, readTextFile } = options

  let targetRelativePath: string | null = null
  for (const candidate of resolveImportCandidatePaths(currentFilePath, binding.importPath)) {
    try {
      await statFile(candidate)
      targetRelativePath = candidate
      break
    } catch {
      // 尝试下一个候选后缀 / index 入口
    }
  }
  if (!targetRelativePath) return null

  let targetText: string | null = null
  try {
    targetText = await readTextFile(targetRelativePath)
  } catch {
    targetText = null
  }

  const symbolPosition = (targetText != null ? findImportedSymbolPosition(targetText, binding.importedName) : null) ?? { lineNumber: 1, column: 1 }
  return { relativePath: targetRelativePath, lineNumber: symbolPosition.lineNumber, column: symbolPosition.column }
}
