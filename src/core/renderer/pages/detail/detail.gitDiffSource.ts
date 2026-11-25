const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/

export type GitDiffSourceRow = { kind: 'hunk'; text: string } | { kind: 'context' | 'add' | 'del'; oldLine: number | null; newLine: number | null; text: string }

/**
 * 把 unified diff 还原成“源码行 + 新旧行号”，供内联 diff 用增绿删红渲染。
 * 没有 hunk 头（例如主进程返回的空 diff 提示文案）时返回空数组，调用方按提示文本展示。
 */
export function parseGitDiffSourceRows(content: string): GitDiffSourceRow[] {
  const rows: GitDiffSourceRow[] = []
  let oldLine = 0
  let newLine = 0
  let insideHunk = false
  let sawHunk = false

  for (const line of content.split('\n')) {
    const hunk = HUNK_HEADER_PATTERN.exec(line)
    if (hunk) {
      insideHunk = true
      sawHunk = true
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      rows.push({ kind: 'hunk', text: (hunk[3] ?? '').trim() })
      continue
    }
    if (!insideHunk || line === '' || line.startsWith('\\')) continue
    if (line.startsWith('+')) {
      rows.push({ kind: 'add', oldLine: null, newLine, text: line.slice(1) })
      newLine += 1
      continue
    }
    if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldLine, newLine: null, text: line.slice(1) })
      oldLine += 1
      continue
    }
    const text = line.startsWith(' ') ? line.slice(1) : line
    rows.push({ kind: 'context', oldLine, newLine, text })
    oldLine += 1
    newLine += 1
  }

  return sawHunk ? rows : []
}
