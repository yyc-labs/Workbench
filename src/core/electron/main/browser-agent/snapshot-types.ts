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
  /** 所属表单字段容器（`data-form-field-id`），让模型能按字段 id 定位。 */
  fieldId?: string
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
  /**
   * 可见但没拿到 ref 的交互元素数：索引完整 ≠ 全站扫完，搜索「0 命中」要同时看这个数，
   * 否则会把「没索引到」误报成「页面上没有」。
   */
  unindexedInteractive?: number
  /** 漏索引控件的具体描述（最多 3 个）：只有计数时模型无法判断漏的是不是自己要找的。 */
  unindexedInteractiveSamples?: string[]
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
  unindexedInteractive: number
  unindexedInteractiveSamples: string[]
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
  /** 产出这份结果的主进程构建标签（`版本+git short sha`）：用来分辨模型/用户跑的是哪一版包。 */
  build?: string
  epoch: number
  totalNodes: number
  scannedNodes: number
  indexedNodes: number
  captureTruncated: boolean
  /** 可见但没拿到 ref 的交互元素数；>0 时 searchComplete 恒为 false。 */
  unindexedInteractive?: number
  /** 漏索引控件的具体描述（最多 3 个），与计数一起给。 */
  unindexedInteractiveSamples?: string[]
  documentStale: boolean
  nodes: SnapshotNodeView[]
  nextCursor?: string
  matches?: number
  searchComplete?: boolean
  fieldTruncated?: boolean
  note?: string
}

/** 表单快照（mode="form"）：控件级读模型，省掉模型自己写 evaluate 扒 DOM。 */
export interface FormFieldState {
  label: string
  /** 字段容器 id（`data-form-field-id`），可直接拼选择器再次定位。 */
  fieldId?: string
  /** 控件种类：text / search / textarea / select / checkbox / radio / file。 */
  kind: string
  required: boolean
  visible: boolean
  value?: string
  /**
   * 值不是控件自身的 `value`，而是从展示文本/属性读出来的（自定义下拉的 `input.value` 永远不回写）。
   * 实际选中值属于“读得到但不在 DOM value 里”，模型据此知道为什么再定位 input 会看到空值。
   */
  valueFrom?: 'display'
  placeholder?: string
  checked?: boolean
  /** 校验错误文案（表单未提交时通常为空）。 */
  error?: string
  /** 是否为空（必填 + 空 = 提交前必须补）。 */
  empty: boolean
}

export interface FormStatePayload {
  fields: FormFieldState[]
  /** 必填但为空的控件数。 */
  emptyRequired: number
  /** 有错误文案的控件数。 */
  errorCount: number
  /** 字段数量上限是否截断。 */
  truncated: boolean
}

/** 交互签名：点击前后各采一次，用差值告诉模型「点了之后页面变成了什么」。 */
export interface InteractionSignature {
  /** 可见弹层选项数（role=option/menuitem 与 dropdown/popper 内的条目）。 */
  optionCount: number
  /** 前几个选项文案。 */
  optionSample: string[]
  /** 可见的 aria-expanded 元素（`name:true`）。 */
  expanded: string[]
  /** 可见 dialog 数。 */
  dialogCount: number
  /** 当前焦点元素文案。 */
  focus: string
  /** DOM 节点总数（粗略量级，用于判断页面是否重生）。 */
  domNodes: number
}
