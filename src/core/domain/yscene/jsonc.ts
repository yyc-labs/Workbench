/**
 * JSONC（JSON with Comments）→ JS 值。
 *
 * `.yscene` 与它的 `$include` 片段共用这一套语法：允许 `//`、`/* *\/` 注释和尾随逗号，
 * 其余一律是标准 JSON。实现是「先把注释替换成等长空白、再抹掉尾随逗号、最后交给 JSON.parse」，
 * 因此不需要第三方解析器，也保留了原始文本的行列位置（`JSON.parse` 报错行号仍然对得上源文件）。
 */

export type JsoncParseResult = { ok: true; value: unknown } | { ok: false; message: string }

function stripComments(text: string): string {
  const chars = text.split('')
  let inString = false
  let escaped = false
  let index = 0

  const blank = (from: number, to: number) => {
    for (let cursor = from; cursor < to; cursor += 1) chars[cursor] = chars[cursor] === '\n' ? '\n' : ' '
  }

  while (index < chars.length) {
    const char = chars[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      index += 1
      continue
    }
    if (char === '"') {
      inString = true
      index += 1
      continue
    }
    if (char === '/' && chars[index + 1] === '/') {
      const end = text.indexOf('\n', index)
      const stop = end === -1 ? chars.length : end
      blank(index, stop)
      index = stop
      continue
    }
    if (char === '/' && chars[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      // 未闭合的块注释按「注释到文件尾」处理，让 JSON.parse 去报真正的语法错误。
      const stop = end === -1 ? chars.length : end + 2
      blank(index, stop)
      index = stop
      continue
    }
    index += 1
  }

  return chars.join('')
}

function stripTrailingCommas(text: string): string {
  const chars = text.split('')
  let inString = false
  let escaped = false

  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char !== ',') continue
    let cursor = index + 1
    while (cursor < chars.length && /[\s\r\n\t]/.test(chars[cursor])) cursor += 1
    if (chars[cursor] === '}' || chars[cursor] === ']') chars[index] = ' '
  }

  return chars.join('')
}

export function parseJsonc(text: string): JsoncParseResult {
  const prepared = stripTrailingCommas(stripComments(text))
  try {
    return { ok: true, value: JSON.parse(prepared) }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
