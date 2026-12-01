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

export type GitDiffChangeGroup = {
  /** 该改动块在 SourceDiffViewer rows 中的起始下标，用于定位跳转。 */
  rowIndex: number
  startLine: number
  endLine: number
  added: number
  deleted: number
  preview: string
}

/** 把连续的增删行归成一个改动块，供“结构”卡片列出可跳转的改动位置。 */
export function buildDiffChangeGroups(rows: GitDiffSourceRow[]): GitDiffChangeGroup[] {
  const groups: GitDiffChangeGroup[] = []
  let current: GitDiffChangeGroup | null = null

  const flush = () => {
    if (current) groups.push(current)
    current = null
  }

  rows.forEach((row, index) => {
    if (row.kind !== 'add' && row.kind !== 'del') {
      flush()
      return
    }
    const line = (row.kind === 'add' ? row.newLine : row.oldLine) ?? row.oldLine ?? row.newLine ?? 0
    if (!current) {
      current = { rowIndex: index, startLine: line, endLine: line, added: 0, deleted: 0, preview: row.text.trim() }
    } else {
      current.startLine = Math.min(current.startLine, line)
      current.endLine = Math.max(current.endLine, line)
    }
    if (row.kind === 'add') current.added += 1
    else current.deleted += 1
  })
  flush()

  return groups
}
