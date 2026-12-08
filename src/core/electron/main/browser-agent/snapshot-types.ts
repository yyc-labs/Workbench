/** 浏览器快照索引：可持续引用的页面节点索引（不是一次性全量文本）。 */

export interface SnapshotNode {
  ref?: string
  parentRef?: string
  depth: number
  role: string
  name?: string
  /** 正文文本（非交互节点）。 */
  text?: string
  placeholder?: string
  href?: string
  value?: string
  checked?: boolean
  visible: boolean
  enabled: boolean
  tag?: string
  type?: string
  /** 单字段被截短。 */
  fieldTruncated?: boolean
}

export interface SnapshotIndexPayload {
  url: string
  title: string
  totalNodes: number
  scannedNodes: number
  indexedNodes: number
  captureTruncated: boolean
  nodes: SnapshotNode[]
}

export interface SnapshotRecord {
  id: string
  tabId: string
  documentEpoch: number
  pageUrl: string
  title: string
  totalNodes: number
  scannedNodes: number
  indexedNodes: number
  captureTruncated: boolean
  createdAt: number
  lastAccessAt: number
  nodes: SnapshotNode[]
  byRef: Map<string, SnapshotNode>
  /** 同一 tab 下只有最新快照拥有写权限。 */
  latest: boolean
}

export interface SnapshotNodeView extends SnapshotNode {
  /** 祖先路径（页面 > 区域 > 列表），每页独立可理解。 */
  path: string
}

export interface SnapshotResult {
  snapshotId: string
  pageUrl: string
  title: string
  epoch: number
  totalNodes: number
  scannedNodes: number
  indexedNodes: number
  captureTruncated: boolean
  documentStale: boolean
  nodes: SnapshotNodeView[]
  nextCursor?: string
  matches?: number
  searchComplete?: boolean
  fieldTruncated?: boolean
  note?: string
}
