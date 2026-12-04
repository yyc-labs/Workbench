import { AgentToolError, countTextLines, detectTextEol } from '../path-utils'

/**
 * patch_file 的纯逻辑：解析 ops 并应用到文本。
 *
 * 单独成模块是为了可测：不碰 fs、不碰 electron，只做字符串增删。
 * 存在的理由是上下文成本——大文件改动不应该由模型回传全文，只传增量。
 *
 * 行号口径：所有 op 的行号都指「模型读到的那一版」（即 expectedSha256 对应内容），
 * 与 ops 的书写顺序无关。批量应用时把 base 版按行拆成「行 + 插入间隙」一次性重建结果，
 * 不做行号累加偏移：降序写、append 写前面，都不会改错行。
 */

export const MAX_PATCH_OPS = 50

export type FilePatchOp = { type: 'append'; content: string } | { type: 'insertBefore'; line: number; content: string } | { type: 'insertAfter'; line: number; content: string } | { type: 'replaceLines'; startLine: number; endLine: number; content: string } | { type: 'deleteLines'; startLine: number; endLine: number }

export interface FilePatchResult {
  content: string
  changed: boolean
  /** 本次沿用/识别出的换行风格，用于工具回执，避免模型猜。 */
  eol: '\n' | '\r\n'
  /** 结果行数，与 read_file 的 totalLines 同一口径（结尾换行不额外算一行）。 */
  totalLines: number
}

/** 新建行沿用的换行符：与写盘层共用同一套探测，避免同一文件里出现两种行尾。 */
export const detectPatchEol = detectTextEol

function positiveInteger(value: unknown, field: string, opIndex: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}].${field} must be a positive integer line number`, { opIndex })
  }
  return value
}

function patchContent(value: unknown, opIndex: number, type: string): string {
  if (typeof value !== 'string') throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}].content must be a string for type=${type}`, { opIndex })
  return value
}

/** 校验并规范化模型传入的 ops：任一 op 结构不合法都整体拒绝，不做部分应用。 */
export function parseFilePatchOps(value: unknown): FilePatchOp[] {
  if (!Array.isArray(value) || value.length === 0) throw new AgentToolError('INVALID_ARGS', 'ops must be a non-empty array', { missing: ['ops'] })
  if (value.length > MAX_PATCH_OPS) throw new AgentToolError('INVALID_ARGS', `ops supports at most ${MAX_PATCH_OPS} operations per call`)
  return value.map((raw, opIndex): FilePatchOp => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}] must be an object`, { opIndex })
    const item = raw as Record<string, unknown>
    const type = typeof item.type === 'string' ? item.type : ''
    switch (type) {
      case 'append':
        return { type: 'append', content: patchContent(item.content, opIndex, type) }
      case 'insertBefore':
      case 'insertAfter':
        return { type, line: positiveInteger(item.line, 'line', opIndex), content: patchContent(item.content, opIndex, type) }
      case 'replaceLines': {
        const startLine = positiveInteger(item.startLine, 'startLine', opIndex)
        const endLine = positiveInteger(item.endLine, 'endLine', opIndex)
        if (endLine < startLine) throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}].endLine must not be smaller than startLine`, { opIndex })
        return { type, startLine, endLine, content: patchContent(item.content, opIndex, type) }
      }
      case 'deleteLines': {
        const startLine = positiveInteger(item.startLine, 'startLine', opIndex)
        const endLine = positiveInteger(item.endLine, 'endLine', opIndex)
        if (endLine < startLine) throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}].endLine must not be smaller than startLine`, { opIndex })
        return { type, startLine, endLine }
      }
      default:
        throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}].type must be one of append, insertBefore, insertAfter, replaceLines, deleteLines`, { opIndex })
    }
  })
}

interface PatchRange {
  opIndex: number
  /** 1-based 闭区间。 */
  startLine: number
  endLine: number
}

/**
 * 行号越界、区间重叠、插入点落在被替换区间内部，都在落盘前拒绝：宁可整批失败，也不要写出一半。
 * 返回被 replaceLines / deleteLines 占用的区间，供应用阶段直接替换。
 */
function assertPatchTargets(ops: readonly FilePatchOp[], totalLines: number): PatchRange[] {
  const ranges: PatchRange[] = []
  ops.forEach((op, opIndex) => {
    if (op.type === 'append') return
    const isRange = op.type === 'replaceLines' || op.type === 'deleteLines'
    const startLine = isRange ? op.startLine : op.line
    const endLine = isRange ? op.endLine : op.line
    // applyFilePatch 是导出函数：即使调用方绕过 parseFilePatchOps，也不能让倒序区间算出负的删除数。
    if (endLine < startLine) {
      throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}].endLine must not be smaller than startLine`, { opIndex })
    }
    if (totalLines === 0) {
      throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}] targets line ${startLine} but the file is empty; use type=append or write_file mode=overwrite to fill it`, { opIndex, totalLines })
    }
    if (endLine > totalLines) {
      throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}] targets line ${endLine} but the file has ${totalLines} line(s); read the file again before patching`, { opIndex, totalLines })
    }
    if (isRange) ranges.push({ opIndex, startLine, endLine })
  })
  ranges.sort((a, b) => a.startLine - b.startLine)
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1]
    const current = ranges[index]
    if (current.startLine <= previous.endLine) {
      throw new AgentToolError('INVALID_ARGS', `ops[${current.opIndex}] (lines ${current.startLine}-${current.endLine}) overlaps ops[${previous.opIndex}] (lines ${previous.startLine}-${previous.endLine}); merge them into one op or split the call`, { opIndex: current.opIndex, overlapsWith: previous.opIndex })
    }
  }
  // 插入点落在某个被替换/删除区间内部时两个 op 互相矛盾，直接拒绝而不是悄悄挪个位置。
  ops.forEach((op, opIndex) => {
    if (op.type !== 'insertBefore' && op.type !== 'insertAfter') return
    // gap = 插入点前面的行数：insertBefore L 在 L 之前，insertAfter L 在 L 之后。
    const gap = op.type === 'insertBefore' ? op.line - 1 : op.line
    for (const range of ranges) {
      if (gap >= range.startLine && gap < range.endLine) {
        throw new AgentToolError('INVALID_ARGS', `ops[${opIndex}] inserts at line ${op.line}, inside the range of ops[${range.opIndex}] (lines ${range.startLine}-${range.endLine}); merge them into one op or split the call`, { opIndex, insideRangeOf: range.opIndex })
      }
    }
  })
  return ranges
}

/** 把新内容切成行元素，并统一带上目标文件的换行符（末尾空行不加 \r）。 */
function toPatchElements(content: string, pad: string): string[] {
  const parts = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  return parts.map((part, index) => (part === '' && index === parts.length - 1 ? '' : `${part}${pad}`))
}

/**
 * 应用补丁。既有行原样保留（各自带着自己的行尾），只增删/替换元素：
 * 这样未被触碰的行字节不变，不会因为改写整篇而制造巨大 diff。
 */
export function applyFilePatch(content: string, ops: readonly FilePatchOp[]): FilePatchResult {
  const eol = detectPatchEol(content)
  const pad = eol === '\r\n' ? '\r' : ''
  // 结尾换行产生的空元素只是「文件以换行结尾」的标记，不是可编辑的行：行号口径与 read_file 一致。
  const totalLines = countTextLines(content)
  const endsWithNewline = content.endsWith('\n')
  const baseLines = totalLines === 0 ? [] : endsWithNewline ? content.split('\n').slice(0, -1) : content.split('\n')
  const ranges = assertPatchTargets(ops, totalLines)

  // 插入按「间隙下标」归位：gap = 插入点前面的行数（0 = 文件开头，totalLines = 文件结尾）。
  const inserts = new Map<number, string[]>()
  const pushInsert = (gap: number, elements: string[]): void => {
    const existing = inserts.get(gap)
    if (existing) existing.push(...elements)
    else inserts.set(gap, elements)
  }
  for (const op of ops) {
    switch (op.type) {
      case 'append':
        pushInsert(totalLines, toPatchElements(op.content, pad))
        break
      case 'insertBefore':
        pushInsert(op.line - 1, toPatchElements(op.content, pad))
        break
      case 'insertAfter':
        pushInsert(op.line, toPatchElements(op.content, pad))
        break
      default:
        break
    }
  }

  const out: string[] = []
  let rangeIndex = 0
  let lineIndex = 0
  while (lineIndex < totalLines) {
    const gapInserts = inserts.get(lineIndex)
    if (gapInserts) out.push(...gapInserts)
    const range = ranges[rangeIndex]
    if (range && range.startLine - 1 === lineIndex) {
      const op = ops[range.opIndex]
      if (op.type === 'replaceLines') out.push(...toPatchElements(op.content, pad))
      lineIndex = range.endLine
      rangeIndex += 1
      continue
    }
    out.push(baseLines[lineIndex])
    lineIndex += 1
  }
  const tailInserts = inserts.get(totalLines)
  if (tailInserts) out.push(...tailInserts)
  // 末尾换行仍是最后一个元素：文件原本以换行结尾就保持结尾，原本不是就不补。
  if (endsWithNewline) out.push('')
  const result = out.join('\n')
  return { content: result, changed: result !== content, eol, totalLines: countTextLines(result) }
}
