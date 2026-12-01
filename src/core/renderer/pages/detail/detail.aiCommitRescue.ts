/** AI 提交失败时的接管流程：从 auto-git-commit 输出流里解析可复用的提交信息候选（纯函数，不依赖 i18n）。 */

const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g

export type AiCommitMessageCandidate = {
  id: string
  /** 分栏（split）模式下的批次标签，如 "batch 1/3: abc"；单条模式为 null。 */
  batchLabel: string | null
  title: string
  bullets: string[]
}

/** 弹窗/卡片里最多列出的候选条数。 */
export const MAX_RESCUE_CANDIDATES = 8

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_PATTERN, '')
}

/** 脚本的 Write-Step 行（`[auto-commit]`/`[split-apply]` 前缀 + 可选时间戳），用于区分「标记行」与块内内容。 */
function isStepMarker(line: string): boolean {
  return /^\[[a-z0-9-]+\]/i.test(line)
}

/** 去掉脚本步骤行的 `[prefix]`/`[时间戳]` 前缀，留下步骤正文。 */
function stripStepPrefix(line: string): string {
  return line.replace(/^(\[[^\]]*\]\s*)+/, '').trim()
}

/** 匹配 `Commit message:` 标记行（可带 `[auto-commit]`/时间戳前缀），返回行内直接给出的标题（分栏模式）。 */
function matchCommitMessageMarker(line: string): string | null {
  const body = stripStepPrefix(line)
  if (!/^commit message:/i.test(body)) return null
  return body.replace(/^commit message:\s*/i, '').trim() || null
}

function normalizeBatchLabel(line: string): string | null {
  const match = stripStepPrefix(line).match(/^batch\s+\S.*$/i)
  return match ? match[0].trim() : null
}

export function formatCandidateMessage(candidate: Pick<AiCommitMessageCandidate, 'title' | 'bullets'>): string {
  const lines = [candidate.title, ...candidate.bullets]
  return lines.filter((line) => line.trim()).join('\n')
}

/**
 * 解析一次失败运行的输出流，按出现顺序提取提交信息候选：
 * 单条模式 `Commit message:` + 缩进标题 + `- 要点`；分栏模式每批 `commit message: 标题` + `- 要点`。
 */
export function parseAiCommitMessageCandidates(rawText: string): AiCommitMessageCandidate[] {
  const lines = stripAnsi(rawText)
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  type BlockState = 'title' | 'bullets'
  const candidates: AiCommitMessageCandidate[] = []
  let pendingLabel: string | null = null
  let block: { title: string; bullets: string[]; state: BlockState } | null = null

  const closeBlock = () => {
    if (block?.title) {
      candidates.push({ id: `candidate-${candidates.length}`, batchLabel: pendingLabel, title: block.title, bullets: block.bullets })
    }
    block = null
    pendingLabel = null
  }

  for (const line of lines) {
    const markerTitle = matchCommitMessageMarker(line)
    if (markerTitle !== null || /^commit message:\s*$/i.test(stripStepPrefix(line))) {
      // 保留刚出现过的 batch 标签归属本条信息，其余旧状态随块关闭清零。
      const label: string | null = /^batch\s/i.test(stripStepPrefix(pendingLabel ?? '')) ? pendingLabel : null
      closeBlock()
      pendingLabel = label
      block = { title: markerTitle ?? '', bullets: [], state: markerTitle ? 'bullets' : 'title' }
      continue
    }
    if (!block && isStepMarker(line) && !normalizeBatchLabel(line)) continue

    const batchLabel = normalizeBatchLabel(line)
    if (batchLabel) {
      closeBlock()
      pendingLabel = batchLabel
      continue
    }

    if (!block) continue
    if (line.startsWith('- ')) {
      // 保留 `- ` 前缀，拼出的正文即符合提交信息惯例。
      if (block.state === 'bullets' || block.title) block.bullets.push(line)
      continue
    }
    if (block.state === 'title' && !block.title && !isStepMarker(line)) {
      block.title = line
      block.state = 'bullets'
      continue
    }
    closeBlock()
  }
  closeBlock()

  const seen = new Set<string>()
  const deduped: AiCommitMessageCandidate[] = []
  for (const candidate of candidates) {
    const key = formatCandidateMessage(candidate)
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push({ ...candidate, id: `candidate-${deduped.length}` })
    if (deduped.length >= MAX_RESCUE_CANDIDATES) break
  }
  return deduped
}
