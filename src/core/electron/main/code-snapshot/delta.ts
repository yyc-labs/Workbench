/**
 * 快照增量存储：文本 patch 的生成与应用（纯函数，零依赖）。
 *
 * 为什么不用 `git diff --no-index` 生成：基线内容（git cat-file）与工作区内容此刻都已在内存里，
 * 自研 diff 既免去把两侧物化到同一文件系统的跨边界问题（WSL 项目尤其），也保证生成端与应用端
 * 是同一份可单测的实现。
 *
 * patch 必须绑定准确基线：头部写基线内容的 SHA-256，应用前先复核，不匹配直接判失败回退完整快照。
 */

const PATCH_MAGIC = 'WBPATCH1'
const CONTEXT_LINES = 3
/** LCS 动态规划表上限：超过则认为文件差异过大，直接走完整快照。 */
const MAX_DIFF_LINES = 1200

export type TextPatchOptions = {
  /** 基线内容的 SHA-256，写进 patch 头供应用前复核。 */
  baseHash: string
  maxLines?: number
}

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split('\n')
  // 末尾换行会多出一个空串，标记后在重组时还原，避免无尾换行的文件被加一个空行。
  if (lines.length > 0 && lines[lines.length - 1] === '' && text.endsWith('\n')) {
    lines.pop()
    return lines
  }
  return lines
}

function joinLines(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) return ''
  return trailingNewline ? `${lines.join('\n')}\n` : lines.join('\n')
}

type EditOp = { kind: 'keep' | 'del' | 'ins'; line: string }

/** 经典 LCS 回溯；规模上限由调用方把守（超上限返回 null 走完整快照）。 */
function editScript(a: string[], b: string[], maxCells: number): EditOp[] | null {
  const rows = a.length
  const cols = b.length
  if (rows * cols > maxCells) return null

  // table[i][j] = a[i..] 与 b[j..] 的 LCS 长度，用一维 Int32Array 摊平省内存。
  const width = cols + 1
  const table = new Int32Array((rows + 1) * width)
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      const current = i * width + j
      if (a[i] === b[j]) {
        table[current] = table[(i + 1) * width + (j + 1)] + 1
      } else {
        const down = table[(i + 1) * width + j]
        const right = table[i * width + (j + 1)]
        table[current] = down >= right ? down : right
      }
    }
  }

  const ops: EditOp[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (a[i] === b[j]) {
      ops.push({ kind: 'keep', line: a[i] })
      i += 1
      j += 1
      continue
    }
    if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
      ops.push({ kind: 'del', line: a[i] })
      i += 1
    } else {
      ops.push({ kind: 'ins', line: b[j] })
      j += 1
    }
  }
  while (i < rows) {
    ops.push({ kind: 'del', line: a[i] })
    i += 1
  }
  while (j < cols) {
    ops.push({ kind: 'ins', line: b[j] })
    j += 1
  }
  return ops
}

type RawHunk = { oldStart: number; newStart: number; lines: EditOp[] }

/** 把 edit script 切成带上下文的 hunk（相邻变更间距 <= 2*context 时合并）。 */
function toHunks(ops: EditOp[]): RawHunk[] {
  const changedIndexes: number[] = []
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index].kind !== 'keep') changedIndexes.push(index)
  }
  if (!changedIndexes.length) return []

  const groups: Array<number[]> = []
  let current: number[] = [changedIndexes[0]]
  for (let pointer = 1; pointer < changedIndexes.length; pointer += 1) {
    const previous = changedIndexes[pointer - 1]
    const now = changedIndexes[pointer]
    if (now - previous <= CONTEXT_LINES * 2) current.push(now)
    else {
      groups.push(current)
      current = [now]
    }
  }
  groups.push(current)

  const hunks: RawHunk[] = []
  for (const group of groups) {
    const first = Math.max(0, group[0] - CONTEXT_LINES)
    const last = Math.min(ops.length - 1, group[group.length - 1] + CONTEXT_LINES)
    let oldStart = 1
    let newStart = 1
    for (let index = 0; index < first; index += 1) {
      if (ops[index].kind !== 'ins') oldStart += 1
      if (ops[index].kind !== 'del') newStart += 1
    }
    hunks.push({ oldStart, newStart, lines: ops.slice(first, last + 1) })
  }
  return hunks
}

function renderHunk(hunk: RawHunk): string {
  let oldLines = 0
  let newLines = 0
  const body: string[] = []
  for (const op of hunk.lines) {
    if (op.kind === 'keep') {
      oldLines += 1
      newLines += 1
      body.push(` ${op.line}`)
    } else if (op.kind === 'del') {
      oldLines += 1
      body.push(`-${op.line}`)
    } else {
      newLines += 1
      body.push(`+${op.line}`)
    }
  }
  return `@@ -${hunk.oldStart},${oldLines} +${hunk.newStart},${newLines} @@\n${body.join('\n')}`
}

/**
 * 生成 patch；返回 null 表示不值得或不支持（无变更、差异过大、patch 不比整文件小），调用方存完整快照。
 */
export function createTextPatch(base: string, current: string, options: TextPatchOptions): string | null {
  if (base === current) return null
  const maxLines = options.maxLines ?? MAX_DIFF_LINES
  const baseLines = splitLines(base)
  const currentLines = splitLines(current)
  if (baseLines.length > maxLines || currentLines.length > maxLines) return null

  const ops = editScript(baseLines, currentLines, maxLines * maxLines)
  if (!ops) return null
  const hunks = toHunks(ops)
  if (!hunks.length) return null

  const patch = `${PATCH_MAGIC}\nbase=${options.baseHash}\n${hunks.map(renderHunk).join('\n')}\n`
  // 差异接近整文件时 patch 反而更大，退回完整对象。
  if (Buffer.byteLength(patch, 'utf-8') >= Buffer.byteLength(current, 'utf-8')) return null
  return patch
}

type ParsedHunk = { oldStart: number; oldLines: number; newStart: number; lines: string[] }

const HUNK_HEADER_PATTERN = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/

function parsePatch(patch: string): { baseHash: string; hunks: ParsedHunk[] } | null {
  const lines = patch.split('\n')
  if (lines[0] !== PATCH_MAGIC) return null
  const baseHash = /^base=([0-9a-f]{64})$/.exec(lines[1] || '')?.[1]
  if (!baseHash) return null

  const hunks: ParsedHunk[] = []
  let cursor = 2
  while (cursor < lines.length) {
    const header = HUNK_HEADER_PATTERN.exec(lines[cursor])
    if (!header) {
      cursor += 1
      continue
    }
    const hunk: ParsedHunk = {
      oldStart: Number(header[1]),
      oldLines: Number(header[2]),
      newStart: Number(header[3]),
      lines: [],
    }
    cursor += 1
    while (cursor < lines.length) {
      const line = lines[cursor]
      if (!line.startsWith(' ') && !line.startsWith('-') && !line.startsWith('+')) break
      hunk.lines.push(line)
      cursor += 1
    }
    hunks.push(hunk)
  }
  return { baseHash, hunks }
}

/**
 * 严格应用：上下文必须逐行对上，不做模糊匹配。任何不一致返回 null，调用方据此判定快照不可重建。
 */
export function applyTextPatch(base: string, patch: string, expectedBaseHash?: string): string | null {
  const parsed = parsePatch(patch)
  if (!parsed) return null
  if (expectedBaseHash && parsed.baseHash !== expectedBaseHash.trim().toLowerCase()) return null

  const trailingNewline = base.endsWith('\n')
  const baseLines = splitLines(base)
  const result: string[] = []
  let cursor = 0

  for (const hunk of parsed.hunks) {
    const hunkStart = hunk.oldStart - 1
    if (hunkStart < cursor || hunkStart > baseLines.length) return null
    while (cursor < hunkStart) {
      result.push(baseLines[cursor])
      cursor += 1
    }
    let consumedOld = 0
    for (const line of hunk.lines) {
      const marker = line[0]
      const text = line.slice(1)
      if (marker === ' ') {
        if (baseLines[cursor] !== text) return null
        result.push(text)
        cursor += 1
        consumedOld += 1
        continue
      }
      if (marker === '-') {
        if (baseLines[cursor] !== text) return null
        cursor += 1
        consumedOld += 1
        continue
      }
      result.push(text)
    }
    if (consumedOld !== hunk.oldLines) return null
  }

  while (cursor < baseLines.length) {
    result.push(baseLines[cursor])
    cursor += 1
  }
  return joinLines(result, trailingNewline)
}
