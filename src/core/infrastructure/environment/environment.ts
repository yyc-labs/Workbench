/**
 * Environment Adapter 接口（docs/todo/22 §4.1）。
 *
 * Windows / WSL 不是路径参数，而是明确的运行环境对象：文件操作必须发生在
 * Agent 实际读取文件的文件系统环境中。application 用例只见本文件接口。
 */

export interface RunOptions {
  cwd?: string
  env?: Record<string, string>
  /** 文件内容经 stdin 传入，不进命令行。 */
  stdin?: string | Uint8Array
  timeoutMs?: number
}

export interface RunResult {
  /** spawn 被信号终止时 code 为 null。 */
  code: number | null
  signal?: string
  timedOut?: boolean
  stdout: string
  stderr: string
}

export interface DirEntry {
  name: string
  kind: 'file' | 'dir' | 'other'
}

export interface FsBridge {
  readFile(filePath: string): Promise<string>
  /** 覆盖式写入（父目录需已存在；原子写由 application 层 staging+rename 负责）。 */
  writeFile(filePath: string, content: string): Promise<void>
  exists(filePath: string): Promise<boolean>
  isDirectory(filePath: string): Promise<boolean>
  listDir(dirPath: string): Promise<DirEntry[]>
  /** 递归列出目录下全部文件的相对路径（posix 风格分隔、排序）；目录不存在返回 []。 */
  glob(dirPath: string): Promise<string[]>
  mkdir(dirPath: string): Promise<void>
  rename(fromPath: string, toPath: string): Promise<void>
  removeFile(filePath: string): Promise<void>
  removeTree(dirPath: string): Promise<void>
  /** 解析符号链接与 .. ；路径不存在时抛错（对将创建的目标先 realpath 父目录）。 */
  realpath(filePath: string): Promise<string>
  /** 文件内容 sha256（hex）；不存在返回 null。 */
  sha256(filePath: string): Promise<string | null>
}

export interface EnvironmentAdapter {
  /** 'windows' | `wsl:${distro}` */
  readonly id: string
  fs: FsBridge
  homeDir(): Promise<string>
  /** 只在所属环境内展开 ~/%USERPROFILE%，不做跨环境翻译。 */
  resolveUserPath(inputPath: string): Promise<string>
  which(bin: string): Promise<string | null>
  run(command: string, args: string[], options?: RunOptions): Promise<RunResult>
}

/** 环境类错误统一异常：cli 层按 code 映射退出码 3。 */
export class EnvironmentError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'EnvironmentError'
  }
}
