/**
 * 「代码引用快照」的稳定标识与对象路径规则（纯函数）。
 *
 * 为什么不能复用 `TranscriptReference.id`：`createReferenceId()` 产出的是位置序号
 * （`<sessionId>-ref-<n>`，见 shared/transcript/transcript.parser.ts），正文前面插入一段文字
 * 就会让后续所有 id 后移，快照关联会集体错位。refKey 只依赖
 * 「会话 + 路径 + 行锚点 + 同锚点重复序号」，不受前文增删影响。
 *
 * 这里刻意不引 `node:crypto`：`src/core/shared/**` 同时被 tsconfig.web.json（`types: []`）纳入编译，
 * 引 node 模块会直接编译失败。refKey 只需要确定性与低碰撞，不是安全摘要；
 * 内容寻址用的 SHA-256 在主进程 `code-snapshot/object-store.ts` 计算。
 */

const FNV_PRIME = 0x01000193
/** 四条不同初始值的 FNV-1a 链拼成 128 位，避免单条 32 位链在长路径上的碰撞率。 */
const HASH_SEEDS = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]

function fnv1a32(value: string, seed: number): number {
  let hash = seed >>> 0
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, FNV_PRIME) >>> 0
  }
  return hash >>> 0
}

/** 稳定散列：同一输入在任何进程、任何运行顺序下得到同一个 32 位十六进制串。 */
export function stableHashHex(value: string): string {
  return HASH_SEEDS.map((seed, lane) =>
    fnv1a32(lane === 0 ? value : `${lane}:${value}`, seed)
      .toString(16)
      .padStart(8, '0'),
  ).join('')
}

/** 行锚点：单行 `L300`，区间 `L300-320`。行号非正数时按 1 处理。 */
export function buildLineAnchor(startLine: number, endLine?: number): string {
  const from = Math.max(1, Math.floor(Number.isFinite(startLine) ? startLine : 1))
  const rawTo = Number.isFinite(endLine ?? Number.NaN) ? Math.floor(endLine as number) : from
  const to = Math.max(from, rawTo)
  return to === from ? `L${from}` : `L${from}-${to}`
}

export type RefKeyInput = {
  sessionId: string
  relativePath: string
  /** 源文件锚点（`L300` / `L300-320`），由 buildLineAnchor 产出。 */
  lineAnchor: string
  /** 同一会话内同一 (路径, 锚点) 第 N 次出现，从 0 起。 */
  occurrence: number
}

/**
 * 快照查找键。`sessionId` 必须参与：否则两份转录引用同一文件同一行会撞成一条记录，
 * 而它们的抓取时刻与内容可能不同。`projectId` 不入键（可由会话推出，且避免项目 id 变化时无谓失效）。
 */
export function buildRefKey(input: RefKeyInput): string {
  const normalizedPath = input.relativePath.trim().replace(/\\/g, '/')
  const occurrence = Math.max(0, Math.floor(Number.isFinite(input.occurrence) ? input.occurrence : 0))
  return stableHashHex(`${input.sessionId.trim()}\n${normalizedPath}\n${input.lineAnchor}\n${occurrence}`)
}

export type ReferenceOccurrenceSeed = {
  sessionId: string
  relativePath: string
  lineAnchor: string
}

/**
 * 按文档顺序给一批引用分配 occurrence，并产出各自的 refKey。
 * 提取成纯函数是为了让「抓取时」与「解析时」用完全相同的计数规则，否则两侧算出的键对不上。
 */
export function assignRefKeys<T extends ReferenceOccurrenceSeed>(references: readonly T[]): Array<T & { refKey: string }> {
  const seen = new Map<string, number>()
  return references.map((reference) => {
    const bucket = `${reference.sessionId}\n${reference.relativePath.replace(/\\/g, '/')}\n${reference.lineAnchor}`
    const occurrence = seen.get(bucket) ?? 0
    seen.set(bucket, occurrence + 1)
    return { ...reference, refKey: buildRefKey({ ...reference, occurrence }) }
  })
}

/**
 * 转录引用当前只有单个源行号（`path:300`），区间锚点留待支持选区引用后再启用。
 * 解析器与读缓存两处都走这里，保证同一份正文在任何时刻算出同一批键。
 */
export function withReferenceRefKeys<T extends { sessionId: string; relativePath: string; lineNumber?: number }>(references: readonly T[]): Array<T & { refKey: string }> {
  return assignRefKeys(
    references.map((reference) => ({
      ...reference,
      lineAnchor: buildLineAnchor(Number.isFinite(reference.lineNumber) ? (reference.lineNumber as number) : 1),
    })),
  )
}

/** CAS 对象在项目对象库内的相对路径：`sha256/ab/abcdef...`（前 2 位分片）。 */
export function objectRelativePath(hash: string): string {
  const normalized = hash.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new Error(`Invalid content hash: ${hash.slice(0, 16)}`)
  }
  return `sha256/${normalized.slice(0, 2)}/${normalized}`
}
