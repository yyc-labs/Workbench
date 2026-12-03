import type { BrowserSnapshotNode, BrowserSnapshotPayload } from './snapshot-types'

export const BROWSER_SNAPSHOT_MAX_CHARS = 12_000

function sanitizeName(value: string | undefined): string {
  if (!value) return ''
  return value.replace(/\s+/g, ' ').replace(/"/g, "'").trim()
}

function stateBits(node: BrowserSnapshotNode): string[] {
  const bits: string[] = []
  if (node.checked !== undefined) bits.push(node.checked ? 'checked' : 'unchecked')
  if (node.disabled) bits.push('disabled')
  if (node.value !== undefined) bits.push(`value="${sanitizeName(node.value)}"`)
  if (node.placeholder !== undefined) bits.push(`placeholder="${sanitizeName(node.placeholder)}"`)
  if (node.href !== undefined) {
    const href = node.href.length > 160 ? `${node.href.slice(0, 160)}…` : node.href
    bits.push(`href=${href}`)
  }
  return bits
}

function formatNode(node: BrowserSnapshotNode): string {
  const indent = '  '.repeat(Math.min(Math.max(0, node.depth), 12))
  const ref = node.ref ? ` [${node.ref}]` : ''
  const name = sanitizeName(node.name)
  const namePart = name ? ` "${name}"` : ''
  const bits = stateBits(node)
  return `${indent}- ${node.role}${namePart}${ref}${bits.length ? ` ${bits.join(' ')}` : ''}`
}

export function serializeBrowserSnapshot(payload: BrowserSnapshotPayload, maxChars = BROWSER_SNAPSHOT_MAX_CHARS): { text: string; nodeCount: number; truncated: boolean } {
  const header = [`URL: ${payload.url}`, `Title: ${payload.title || '(untitled)'}`]
  const lines: string[] = []
  let used = header.join('\n').length
  let omitted = 0
  for (const node of payload.nodes) {
    const line = formatNode(node)
    if (used + line.length + 1 > maxChars) {
      omitted = payload.nodes.length - lines.length
      break
    }
    lines.push(line)
    used += line.length + 1
  }
  const truncated = payload.truncated || omitted > 0
  const tail = truncated ? ['… (snapshot truncated; call browser_snapshot again or scroll to see the rest)'] : []
  return {
    text: [...header, '', ...lines, ...(tail.length ? ['', ...tail] : [])].join('\n'),
    nodeCount: lines.length,
    truncated,
  }
}
