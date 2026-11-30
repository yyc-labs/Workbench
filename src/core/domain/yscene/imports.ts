import { parseJsonc, isJsonRecord } from './jsonc'
import { resolveResourcePath } from './semantic-validator'
import type { YSceneDiagnostic } from './types'

/**
 * `.yscene` 的片段展开层（`$include`）。
 *
 * 这一层只负责「文件组织」：读文件、展开数组、记录来源。展开完成后交给 `scene.parser.ts`
 * 的对象里不再有任何 `$include`，Parser 只认识完整的 Module / Instance / Group / Edge / Interaction，
 * 两套体系互不知晓。这里也不碰 Electron：文件读取由调用方注入，便于单测直接喂内存对象。
 */

export const YSCENE_INCLUDE_KEY = '$include'

/** Include 只做数组拼接，不做对象合并：这几类集合是唯一的挂载位置。 */
export const YSCENE_INCLUDE_COLLECTIONS = ['modules', 'instances', 'groups', 'edges', 'interactions'] as const
export type YSceneIncludeCollection = (typeof YSCENE_INCLUDE_COLLECTIONS)[number]

/** 片段套片段最多 8 层，超了就是写错了，继续递归没有意义。 */
export const YSCENE_INCLUDE_MAX_DEPTH = 8

export type SceneSourceOrigin = {
  /** 声明该条目的项目内 posix 路径（入口或某个片段）。 */
  filePath: string
  /** 该文件所在目录；条目内部的相对路径一律以它为基准。入口在项目根时为空串。 */
  baseDir: string
  /** 条目在来源文件内部的 JSON Pointer，如 `/instances/1`。 */
  sourcePointer: string
  /** 来源数组内的序号（从 0 起），展示成「第 N 条」。 */
  itemIndex: number
}

export type ExpandedScene = {
  /** 已完全展开的场景对象；入口本身不可解析时为 null。 */
  manifest: unknown
  /** 展开后 JSON Pointer → 来源。用 Map 而不是 WeakMap：Zod 会复制出新对象，引用身份留不住。 */
  origins: Map<string, SceneSourceOrigin>
  /** 参与展开的全部项目内路径（含入口），供文件监听与依赖展示。 */
  dependencies: string[]
  diagnostics: YSceneDiagnostic[]
}

export type ExpandSceneIncludesInput = {
  source: string
  /** 入口 `.yscene` 相对项目根的 posix 路径。 */
  sceneRelativePath: string
  /** 由调用方提供的项目内文件读取（渲染层走 readProjectFile，单测走 Map）。 */
  readFile: (relativePath: string) => Promise<string>
}

function dirOf(relativePath: string): string {
  const segments = relativePath.split('/')
  segments.pop()
  return segments.join('/')
}

/**
 * 按 JSON Pointer 找最贴近的来源：`/instances/3/payload/document` 归属 `/instances/3` 那条声明。
 * Parser 和诊断都要靠它把错误指回真正的文件。
 */
export function lookupSceneOrigin(origins: Map<string, SceneSourceOrigin>, pointer: string): SceneSourceOrigin | null {
  if (origins.size === 0) return null
  let cursor = pointer
  for (;;) {
    const origin = origins.get(cursor)
    if (origin) return origin
    const cut = cursor.lastIndexOf('/')
    if (cut <= 0) return null
    cursor = cursor.slice(0, cut)
  }
}

/** 条目声明所在目录：片段内的 `../modules/x.svg` 相对片段自己，而不是入口。 */
export function sceneOriginBaseDir(origins: Map<string, SceneSourceOrigin>, pointer: string, sceneRelativePath: string): string {
  return lookupSceneOrigin(origins, pointer)?.baseDir ?? dirOf(sceneRelativePath)
}

type IncludeState = {
  readFile: (relativePath: string) => Promise<string>
  origins: Map<string, SceneSourceOrigin>
  dependencies: Set<string>
  diagnostics: YSceneDiagnostic[]
}

function pushIssue(state: IncludeState, level: YSceneDiagnostic['level'], code: string, message: string, filePath: string, pointer: string, itemIndex: number): void {
  state.diagnostics.push({ level, code, message: `${message} (${filePath} · 第 ${itemIndex + 1} 条)`, path: pointer, file: filePath })
}

function readIncludeDeclaration(entry: unknown): { kind: 'none' } | { kind: 'invalid-keys' } | { kind: 'invalid-path' } | { kind: 'path'; value: string } {
  if (!isJsonRecord(entry) || !(YSCENE_INCLUDE_KEY in entry)) return { kind: 'none' }
  // 混写普通字段会被静默丢弃，协议要求严格拒绝：$include 必须单独成对象。
  if (Object.keys(entry).length > 1) return { kind: 'invalid-keys' }
  const value = entry[YSCENE_INCLUDE_KEY]
  if (typeof value !== 'string' || value.trim() === '') return { kind: 'invalid-path' }
  return { kind: 'path', value }
}

/** 递归收集展开后仍残留的 `$include`：出现在四个集合元素以外的位置都属于非法挂载。 */
function findStrayIncludes(node: unknown, pointer: string, limit = 400): string[] {
  const found: string[] = []
  const walk = (value: unknown, at: string) => {
    if (found.length >= limit) return
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${at}/${index}`))
      return
    }
    if (!isJsonRecord(value)) return
    if (YSCENE_INCLUDE_KEY in value) found.push(at)
    for (const [key, child] of Object.entries(value)) walk(child, `${at}/${key}`)
  }
  walk(node, pointer)
  return found
}

async function appendEntries(state: IncludeState, out: unknown[], entries: unknown[], collection: YSceneIncludeCollection, declaringFile: string, stack: string[], depth: number): Promise<void> {
  const baseDir = dirOf(declaringFile)
  for (let index = 0; index < entries.length; index += 1) {
    const sourcePointer = `/${collection}/${index}`
    const entry = entries[index]
    const include = readIncludeDeclaration(entry)

    if (include.kind === 'invalid-keys') {
      pushIssue(state, 'error', 'scene.include.mixed-keys', `\`${YSCENE_INCLUDE_KEY}\` must be the only key in its object`, declaringFile, sourcePointer, index)
      continue
    }
    if (include.kind === 'invalid-path') {
      pushIssue(state, 'error', 'scene.include.invalid-path', `\`${YSCENE_INCLUDE_KEY}\` must be a non-empty path string`, declaringFile, sourcePointer, index)
      continue
    }
    if (include.kind === 'path') {
      await appendInclude(state, out, collection, include.value, declaringFile, sourcePointer, index, stack, depth)
      continue
    }

    state.origins.set(`/${collection}/${out.length}`, { filePath: declaringFile, baseDir, sourcePointer, itemIndex: index })
    out.push(entry)
  }
}

async function appendInclude(state: IncludeState, out: unknown[], collection: YSceneIncludeCollection, reference: string, declaringFile: string, sourcePointer: string, itemIndex: number, stack: string[], depth: number): Promise<void> {
  if (depth >= YSCENE_INCLUDE_MAX_DEPTH) {
    pushIssue(state, 'error', 'scene.include.depth-exceeded', `Include nesting exceeds the limit of ${YSCENE_INCLUDE_MAX_DEPTH} levels`, declaringFile, sourcePointer, itemIndex)
    return
  }
  const resolved = resolveResourcePath(declaringFile, reference)
  if (!resolved.ok) {
    pushIssue(state, 'error', 'scene.include.invalid-path', resolved.reason === 'absolute' ? `Included file "${reference}" must be a project-relative path` : `Included file "${reference}" escapes the project root`, declaringFile, sourcePointer, itemIndex)
    return
  }
  // 环检测只看当前调用栈：同一片段在不同位置各引一次是合法的复用，重复 ID 交给语义层判。
  if (stack.includes(resolved.relativePath)) {
    pushIssue(state, 'error', 'scene.include.cycle', `Include cycle: ${[...stack, resolved.relativePath].join(' → ')}`, declaringFile, sourcePointer, itemIndex)
    return
  }

  let raw: string
  try {
    raw = await state.readFile(resolved.relativePath)
  } catch (error) {
    pushIssue(state, 'error', 'scene.include.missing', `Included file "${resolved.relativePath}" could not be read: ${error instanceof Error ? error.message : String(error)}`, declaringFile, sourcePointer, itemIndex)
    return
  }
  state.dependencies.add(resolved.relativePath)

  const parsed = parseJsonc(raw)
  if (!parsed.ok) {
    pushIssue(state, 'error', 'scene.include.invalid-json', `Included file "${resolved.relativePath}" is not valid JSONC: ${parsed.message}`, declaringFile, sourcePointer, itemIndex)
    return
  }
  if (!Array.isArray(parsed.value)) {
    pushIssue(state, 'error', 'scene.include.expected-array', `Included file "${resolved.relativePath}" must contain an array of ${collection}`, declaringFile, sourcePointer, itemIndex)
    return
  }

  await appendEntries(state, out, parsed.value, collection, resolved.relativePath, [...stack, resolved.relativePath], depth + 1)
}

export async function expandSceneIncludes({ source, sceneRelativePath, readFile }: ExpandSceneIncludesInput): Promise<ExpandedScene> {
  const state: IncludeState = { readFile, origins: new Map(), dependencies: new Set([sceneRelativePath]), diagnostics: [] }

  const entry = parseJsonc(source)
  if (!entry.ok) {
    state.diagnostics.push({ level: 'error', code: 'json.invalid', message: entry.message, file: sceneRelativePath })
    return { manifest: null, origins: state.origins, dependencies: Array.from(state.dependencies), diagnostics: state.diagnostics }
  }
  if (!isJsonRecord(entry.value)) {
    // 根节点形状交给 Zod 报错，展开层不重复定义。
    return { manifest: entry.value, origins: state.origins, dependencies: Array.from(state.dependencies), diagnostics: state.diagnostics }
  }

  const expanded: Record<string, unknown> = { ...entry.value }
  for (const collection of YSCENE_INCLUDE_COLLECTIONS) {
    const declared = entry.value[collection]
    if (declared === undefined) continue
    // 不是数组时原样留着，让 Zod 给出准确的「应该是数组」错误。
    if (!Array.isArray(declared)) continue
    const out: unknown[] = []
    await appendEntries(state, out, declared, collection, sceneRelativePath, [sceneRelativePath], 0)
    expanded[collection] = out
  }

  for (const pointer of findStrayIncludes(expanded, '')) {
    const origin = lookupSceneOrigin(state.origins, pointer)
    const filePath = origin?.filePath ?? sceneRelativePath
    const message = `\`${YSCENE_INCLUDE_KEY}\` is only allowed as an element of ${YSCENE_INCLUDE_COLLECTIONS.map((name) => `"${name}"`).join(' / ')}`
    state.diagnostics.push({ level: 'error', code: 'scene.include.invalid-position', message: `${message} (at ${pointer || '/'})`, path: pointer, file: filePath })
  }

  return { manifest: expanded, origins: state.origins, dependencies: Array.from(state.dependencies), diagnostics: state.diagnostics }
}
