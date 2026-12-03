export interface BrowserSnapshotNode {
  ref?: string
  role: string
  name?: string
  depth: number
  value?: string
  placeholder?: string
  href?: string
  checked?: boolean
  disabled?: boolean
}

export interface BrowserSnapshotPayload {
  url: string
  title: string
  nodes: BrowserSnapshotNode[]
  truncated: boolean
}
