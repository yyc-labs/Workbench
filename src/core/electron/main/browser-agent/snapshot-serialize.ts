import type { SnapshotNode, SnapshotNodeView, SnapshotRecord, SnapshotResult } from './snapshot-types'

export const SNAPSHOT_DEFAULT_MAX_CHARS = 12_000
const FIELD_MAX_CHARS = 160

function clipField(value: string | undefined): { value: string | undefined; truncated: boolean } {
  if (value === undefined) return { value: undefined, truncated: false }
  if (value.length <= FIELD_MAX_CHARS) return { value, truncated: false }
  return { value: `${value.slice(0, FIELD_MAX_CHARS)}…`, truncated: true }
}

function labelOf(node: SnapshotNode): string {
  return (node.name || node.text || node.role).slice(0, 60)
}

function buildPath(record: SnapshotRecord, node: SnapshotNode): string {
  const parts: string[] = []
  let current: SnapshotNode | undefined = node
  let guard = 0
  while (current && guard < 6) {
    guard += 1
    const label = labelOf(current)
    if (label && parts[parts.length - 1] !== label) parts.push(label)
    current = current.parentRef ? record.byRef.get(current.parentRef) : undefined
  }
  parts.reverse()
  const title = record.title || record.pageUrl
  return [title, ...parts].filter(Boolean).join(' > ')
}

/** 把节点转成带祖先路径/字段截断的视图，并按字符预算截断（不破坏节点结构）。 */
export function shapeSnapshotNodes(record: SnapshotRecord, nodes: readonly SnapshotNode[], maxChars = SNAPSHOT_DEFAULT_MAX_CHARS): { nodes: SnapshotNodeView[]; fieldTruncated: boolean } {
  const shaped: SnapshotNodeView[] = []
  let used = 0
  let fieldTruncated = false
  for (const node of nodes) {
    const name = clipField(node.name)
    const text = clipField(node.text)
    const value = clipField(node.value)
    const view: SnapshotNodeView = {
      ...node,
      ...(name.value !== undefined ? { name: name.value } : {}),
      ...(text.value !== undefined ? { text: text.value } : {}),
      ...(value.value !== undefined ? { value: value.value } : {}),
      path: buildPath(record, node),
    }
    if (name.truncated || text.truncated || value.truncated || node.fieldTruncated) {
      view.fieldTruncated = true
      fieldTruncated = true
    }
    const size = JSON.stringify(view).length
    if (used + size > maxChars && shaped.length > 0) break
    used += size
    shaped.push(view)
  }
  return { nodes: shaped, fieldTruncated }
}

export function buildSnapshotResult(
  record: SnapshotRecord,
  input: {
    nodes: readonly SnapshotNode[]
    documentStale: boolean
    nextCursor?: string
    matches?: number
    searchComplete?: boolean
    maxChars?: number
    note?: string
    /** 构建标签（`版本+git short sha`）：header 里报出来，免得靠错误文案猜新旧包。 */
    build?: string
  },
): SnapshotResult {
  const shaped = shapeSnapshotNodes(record, input.nodes, input.maxChars)
  return {
    snapshotId: record.id,
    pageUrl: record.pageUrl,
    title: record.title,
    ...(input.build ? { build: input.build } : {}),
    epoch: record.documentEpoch,
    totalNodes: record.totalNodes,
    scannedNodes: record.scannedNodes,
    indexedNodes: record.indexedNodes,
    captureTruncated: record.captureTruncated,
    unindexedInteractive: record.unindexedInteractive,
    ...(record.unindexedInteractiveSamples.length > 0 ? { unindexedInteractiveSamples: record.unindexedInteractiveSamples } : {}),
    documentStale: input.documentStale,
    nodes: shaped.nodes,
    ...(input.nextCursor ? { nextCursor: input.nextCursor } : {}),
    ...(input.matches !== undefined ? { matches: input.matches } : {}),
    ...(input.searchComplete !== undefined ? { searchComplete: input.searchComplete } : {}),
    ...(shaped.fieldTruncated ? { fieldTruncated: true } : {}),
    ...(input.note ? { note: input.note } : {}),
  }
}

/** 漏索引控件：计数 + 具体是谁（否则模型无法判断要不要改用 selector）。 */
function unindexedLabel(result: SnapshotResult): string {
  if (!result.unindexedInteractive) return ''
  const samples = result.unindexedInteractiveSamples ?? []
  return ` · ${result.unindexedInteractive} visible control(s) not indexed${samples.length > 0 ? `: ${samples.join(' / ')}` : ''}`
}

/** 工具卡/模型的文本形式：一行一个节点，带祖先路径与 ref。 */
export function formatSnapshotText(result: SnapshotResult): string {
  const build = result.build ? ` · build ${result.build}` : ''
  const header = [`URL: ${result.pageUrl}`, `snapshot: ${result.snapshotId} · ${result.indexedNodes}/${result.scannedNodes} indexed · ${result.totalNodes} elements${result.captureTruncated ? ' (index truncated)' : ''}${unindexedLabel(result)}${build}`]
  if (result.documentStale) header.push('document: STALE (page navigated since this snapshot)')
  if (result.matches !== undefined) header.push(`matches: ${result.matches}${result.searchComplete === false ? ' (search incomplete)' : ''}`)
  const lines = result.nodes.map((node) => {
    const ref = node.ref ? ` [${node.ref}]` : ''
    const name = node.name ? ` "${node.name}"` : ''
    const text = node.text ? ` ${node.text}` : ''
    const value = node.value ? ` value="${node.value}"` : ''
    const state = [node.checked === true ? 'checked' : '', node.enabled === false ? 'disabled' : '', node.placeholder ? `placeholder="${node.placeholder}"` : '', node.fieldId ? `field="${node.fieldId}"` : ''].filter(Boolean).join(' ')
    return `- ${node.path}${ref} · ${node.role}${name}${text}${value}${state ? ` (${state})` : ''}`
  })
  const tail = result.nextCursor ? [`… nextCursor: ${result.nextCursor}`] : []
  if (result.note) tail.push(result.note)
  return [...header, '', ...lines, ...tail].join('\n')
}
