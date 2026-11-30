/** GUI scene 文件校验 IPC 契约（docs/todo/22 §3）：完整校验（含资源存在性）走 application 用例，这里只是可序列化的线上类型。 */

export type SceneFileDiagnostic = {
  level: 'error' | 'warning'
  code: string
  message: string
  path?: string
  file?: string
}

export type SceneValidateFileRequest = {
  /** 场景文件绝对路径（Windows 风格或 \\wsl.localhost\... UNC）。 */
  filePath: string
  /** 项目根；资源引用路径以此为基准。 */
  projectRoot?: string
  /** 项目环境是否使用 WSL（renderer 侧 aiEnvironment.mode === 'windows-wsl'）：主进程据此选择 Windows/WSL adapter，distro 取应用 capability（§3 修订记录 rev4.1）。 */
  useWsl?: boolean
}

export type SceneValidateFileResult = {
  ok: boolean
  /** 序列化后的 YSceneManifest（domain/yscene/schema）；解析失败为 null。GUI 渲染仍用本地 domain 解析结果。 */
  manifest: Record<string, unknown> | null
  diagnostics: SceneFileDiagnostic[]
}
