/**
 * yworkbench CLI 机器契约（docs/todo/22 §7）：退出码、错误码表、诊断码表、
 * 信封类型与契约版本常量。GUI 与 CLI 同仓发布，此表是 Skill references 的单一事实来源。
 */

// ---------- 版本常量 ----------

/** 输出信封结构版本。 */
export const YWORKBENCH_SCHEMA_VERSION = 1
/** 诊断协议版本（code 表 + 字段），与应用版本解耦，无兼容破坏不升。 */
export const YWORKBENCH_DIAGNOSTIC_CONTRACT_VERSION = 1
/** manifest.json 支持的文件清单版本。 */
export const YWORKBENCH_MANIFEST_SUPPORTS: readonly number[] = [1]

// ---------- 退出码（§7.2） ----------

export const CLI_EXIT = {
  ok: 0,
  /** 业务性失败（校验不通过、状态机拒绝）。 */
  business: 1,
  /** 用法/参数错误（含 auto 歧义、不支持的 agent、项目根不唯一）。 */
  usage: 2,
  /** 环境/运行时错误（WSL 不可用、node 缺失、目标目录不可写、manifest 损坏）。 */
  environment: 3,
  /** SIGINT 中断（RunResult.code=null + signal 的映射）。 */
  interrupted: 130,
} as const

// ---------- 错误码（稳定字符串表，error.code） ----------

export const CLI_ERROR_CODES = {
  usageError: 'USAGE_ERROR',
  unknownCommand: 'UNKNOWN_COMMAND',
  ambiguousAgent: 'AMBIGUOUS_AGENT',
  unsupportedAgent: 'UNSUPPORTED_AGENT',
  ambiguousEnvironment: 'AMBIGUOUS_ENVIRONMENT',
  projectRootNotFound: 'PROJECT_ROOT_NOT_FOUND',
  projectRootAmbiguous: 'PROJECT_ROOT_AMBIGUOUS',
  stateRejected: 'STATE_REJECTED',
  skillNotFound: 'SKILL_NOT_FOUND',
  manifestCorrupt: 'MANIFEST_CORRUPT',
  environmentUnavailable: 'ENVIRONMENT_UNAVAILABLE',
  nodeMissing: 'NODE_MISSING',
  targetNotWritable: 'TARGET_NOT_WRITABLE',
  pathOutsideRoot: 'PATH_OUTSIDE_ROOT',
  fileNotFound: 'FILE_NOT_FOUND',
  conflictExists: 'CONFLICT_EXISTS',
  interrupted: 'INTERRUPTED',
  internalError: 'INTERNAL_ERROR',
} as const

export type CliErrorCode = (typeof CLI_ERROR_CODES)[keyof typeof CLI_ERROR_CODES]

// ---------- YScene 诊断码（domain 产出的 code 收敛于此，SKILL.md references 引用同表） ----------

export const YSCENE_DIAGNOSTIC_CODES = [
  'schema.invalid',
  // zod 结构问题按 `schema.<issueCode>` 派生，unrecognized_keys 收敛为 unknown-field：
  'schema.unknown-field',
  'schema.version-unsupported',
  'json.invalid',
  'scene.include.invalid-position',
  'instance.size.placeholder',
  'module.id.duplicate',
  'instance.id.duplicate',
  'edge.id.duplicate',
  'module.src.outside-scene-dir',
  'module.src.outside-project',
  'module.src.absolute',
  'module.src.no-extension',
  // 模块类型（缺省按后缀推断：svg / text / mermaid）：
  'module.type.unsupported',
  'instance.module.missing',
  'instance.size.derived',
  'edge.self-reference',
  'edge.from.instance.missing',
  'edge.to.instance.missing',
  'edge.from.port.missing',
  'edge.to.port.missing',
  'edge.from.port.outside',
  'edge.to.port.outside',
  // 跨场景出口桩（端点写成 `scene` 而非 `instance` + `port`）：
  'edge.from.scene.invalid',
  'edge.to.scene.invalid',
  'edge.from.scene.not-yscene',
  'edge.to.scene.not-yscene',
  'edge.scene.anchor.missing',
  // 分组（框由成员实例的包围盒算出，作者不写坐标）：
  'group.id.duplicate',
  'group.instance.missing',
  'group.instance.overlap',
  // 自动布局（scene.layout.mode = "auto"，渲染侧的失败原因）：
  'layout.auto.failed',
  'interaction.instance.missing',
  'interaction.document.invalid',
  'interaction.scene.invalid',
  'interaction.scene.not-yscene',
  'interaction.file.invalid',
  'interaction.element.missing',
  // application 层资源存在性检查追加：
  'resource.not-found',
] as const

// ---------- 输出信封（§7.3） ----------

export interface CliDiagnostic {
  code: string
  /** 稳定字符串表见 YSCENE_DIAGNOSTIC_CODES；severity 由 domain level 折算。 */
  severity: 'error' | 'warning'
  path?: string
  message: string
  hint?: string
}

export interface CliFileResult {
  file: string
  valid: boolean
  diagnostics: CliDiagnostic[]
}

export interface CliErrorEnvelope {
  code: CliErrorCode
  exitCode: number
  message: string
  hint?: string
  candidates?: string[]
}

export interface CliEnvelope {
  ok: boolean
  command: string
  cliVersion: string
  schemaVersion: number
  diagnosticContractVersion: number
  engineVersion?: string
  /** 校验类命令：所有 results 均通过才为 true；与 ok（命令是否成功执行）语义分开。 */
  valid?: boolean
  results?: CliFileResult[]
  summary?: { total: number; passed: number; failed: number }
  /** 数据类命令（skill list/status、doctor）的结构化载荷。 */
  data?: unknown
  error?: CliErrorEnvelope
}

export interface DoctorCheck {
  id: string
  group: 'version' | 'runtime' | 'environment' | 'agent' | 'skill' | 'integration' | 'project'
  status: 'ok' | 'warn' | 'error'
  detail: string
  hint?: string
}
