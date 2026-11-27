/**
 * 「代码引用快照」域契约（类型 only，供 main / preload / renderer 三侧共用）。
 *
 * 语义：文档引用的是创建引用那一刻的完整文件版本，不是工作区实时文件。
 * Git 负责提供版本基线，Workbench 的对象库与索引负责保证长期可读；
 * 对象一律存在应用 userData 下，不写进用户仓库。
 */

export type CodeSnapshotStorageType = 'blob' | 'delta' | 'none'

/** pending 供回填队列跨进程重启续跑；skipped = 明确不参与（原因见 skipReason）。 */
export type CodeSnapshotCaptureState = 'pending' | 'ok' | 'failed' | 'skipped'

export type CodeSnapshotCaptureTrigger = 'editor' | 'scan' | 'backfill'

export type CodeSnapshotBaselineKind = 'git-head' | 'none'

export type CodeSnapshotSkipReason = 'self-referential' | 'oversized' | 'non-text' | 'outside-root' | 'missing' | 'source-out-of-scope'

/** 打开引用时内容从哪来，renderer 据此标注来源与是否可比对。 */
export type CodeSnapshotContentSource = 'snapshot' | 'live' | 'snapshot-corrupt' | 'snapshot-missing'

export interface CodeFileSnapshotRecord {
  refKey: string
  projectId: string
  /** 恒为 `ts-file-<slug>`：只有 .yworkbench/transcripts 扫描所得的转录参与快照。 */
  sessionId: string
  /** 引用时的项目相对路径，仅作元数据，不作为文件的永久身份。 */
  sourcePath: string
  lineAnchor: string
  startLine: number
  endLine: number
  sourceCommit?: string
  sourceBlobOid?: string
  /** 重建后全文 SHA-256，读时校验；空串 = 尚未抓取。 */
  contentHash: string
  captureState: CodeSnapshotCaptureState
  skipReason?: CodeSnapshotSkipReason
  /** captureState 为 failed 时的原因，供诊断与「重试」展示。 */
  error?: string
  storageType: CodeSnapshotStorageType
  /** blob：完整对象；delta：base + patch。全部指向 Workbench 对象库，不引用 Git 对象。 */
  objectHash?: string
  baseHash?: string
  patchHash?: string
  /** 完整文件字节数（体积统计与 GC 用）。 */
  byteSize: number
  capturedAt: number
  captureTrigger: CodeSnapshotCaptureTrigger
  baselineKind: CodeSnapshotBaselineKind
}

export interface CaptureCodeSnapshotRequest {
  projectId: string
  sessionId: string
  /** 扫描链路直接带解析器算好的键；缺省时主进程按 occurrence 复算。 */
  refKey?: string
  relativePath: string
  lineAnchor?: string
  startLine: number
  endLine?: number
  occurrence?: number
  trigger: CodeSnapshotCaptureTrigger
  /** 仅当已有快照读不出来（对象被清、校验不过）时为真：绕过「抓过就不动」，重建这份无历史的记录。 */
  force?: boolean
}

export interface CaptureCodeSnapshotResult {
  ok: boolean
  refKey: string
  captureState: CodeSnapshotCaptureState
  storageType?: CodeSnapshotStorageType
  skipReason?: CodeSnapshotSkipReason
  byteSize?: number
  error?: string
}

/**
 * 读取回退定位：引用没有快照记录（不参与快照的转录、被清空的快照）时，
 * 主进程只能按调用方给出的「项目 + 相对路径」去读工作区文件。
 */
export interface CodeSnapshotReadFallback {
  projectId: string
  relativePath: string
}

export interface CodeSnapshotContentResult {
  refKey: string
  source: CodeSnapshotContentSource
  /** 重建后的完整文件文本；source 非 snapshot 时可能为空。 */
  content?: string
  /** 快照记录的原始路径与锚点，用于展示「这段内容来自哪个文件的哪几行」。 */
  sourcePath?: string
  startLine?: number
  endLine?: number
  capturedAt?: number
  captureTrigger?: CodeSnapshotCaptureTrigger
  baselineKind?: CodeSnapshotBaselineKind
  byteSize?: number
  /** live 回退时带上文件是否存在，避免界面把「已删除」显示成空文件。 */
  fileMissing?: boolean
  /** 回退时说明记录处于哪个阶段，界面据此区分「待抓取 / 不参与快照 / 抓取失败」。 */
  captureState?: CodeSnapshotCaptureState
  skipReason?: CodeSnapshotSkipReason
  error?: string
}

export interface BackfillCodeSnapshotResult {
  attempted: number
  captured: number
  skipped: number
  failed: number
}

export interface CodeSnapshotCompareResult {
  refKey: string
  sourcePath?: string
  /** 快照内容来源；非 snapshot 时 snapshotContent 为空，界面按「无快照」处理。 */
  snapshotSource?: CodeSnapshotContentSource
  snapshotContent?: string
  snapshotCapturedAt?: number
  liveContent?: string
  liveFileMissing?: boolean
}

export interface CodeSnapshotSummary {
  refKey: string
  captureState: CodeSnapshotCaptureState
  storageType: CodeSnapshotStorageType
  sourcePath: string
  lineAnchor: string
  capturedAt: number
  captureTrigger: CodeSnapshotCaptureTrigger
  byteSize: number
  skipReason?: CodeSnapshotSkipReason
}

export interface ProjectSnapshotStats {
  projectId: string
  /** 对象库占用字节（含 patch 与基线对象）。 */
  objectBytes: number
  objectCount: number
  captured: number
  pending: number
  failed: number
  skipped: number
}

export interface CodeSnapshotGcResult {
  removedObjects: number
  removedRecords: number
  freedBytes: number
}

export interface CodeSnapshotExportResult {
  ok: boolean
  projectId: string
  /** 导出的打包文件绝对路径（默认落在 userData 下，由用户另存）。 */
  filePath?: string
  objectCount?: number
  recordCount?: number
  error?: string
}
