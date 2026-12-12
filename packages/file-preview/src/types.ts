/**
 * 文件预览共享模型的公共类型。
 *
 * 这一层只描述「要预览什么」与「宿主能给什么能力」，不含任何 Electron / WebView
 * 专属 API：桌面与手机各自把能力注入 `FilePreviewServices`，viewer 本身两边共用。
 */

/** 归一到「用哪个 viewer」，由扩展名 + 主进程给的语言/kind 共同决定。 */
export type PreviewKind = 'code' | 'markdown' | 'csv' | 'image' | 'pdf' | 'video' | 'audio' | 'docx' | 'unsupported'

export type PreviewFile = {
  /** 项目内 posix 相对路径：宿主拿它换取内容。 */
  path: string
  /** 展示名，缺省时取路径最后一段。 */
  name?: string
  /** 副标题；缺省时展示 `path`（外部文件用它避免显示缓存路径）。 */
  subtitle?: string
  kind: PreviewKind
  /** 主进程判定的语言标识（代码高亮 / Markdown 判定用）。 */
  language?: string
  size?: number
  mtimeMs?: number
  /** 已知不可预览的原因（例如手机端不支持的二进制类型）。 */
  unsupportedReason?: string
}

/** 一次文本分页读取的结果；`nextOffset` 非 null 表示还有下一段。 */
export type TextChunk = {
  content: string
  truncated: boolean
  nextOffset: number | null
  rev: string
  language?: string
  kind?: string
  size?: number
}

/** 二进制整文件内容（宿主内部按协议分块拼接，viewer 只关心最终字节）。 */
export type BinaryContent = {
  bytes: Uint8Array
  mimeType: string
  rev?: string
}

/**
 * 宿主注入的能力集合。
 *
 * 约定：不提供对应函数 = 该能力不可用，由 viewer 自己降级（例如没有 `highlightCode`
 * 就渲染纯文本，没有 `resolveAssetUrl` 就显示图片占位），不要在共享层猜平台。
 */
export type FilePreviewServices = {
  /** 文案翻译；未覆盖的 key 由包内默认中文兜底。 */
  t: (key: string, params?: Record<string, string | number>) => string
  theme: 'light' | 'dark'
  /** 文本分页读取（offset 为字符偏移）。 */
  readText?: (path: string, offset?: number) => Promise<TextChunk>
  /** 二进制整文件读取；`onProgress` 用于大文件进度提示。 */
  readBinary?: (path: string, onProgress?: (loaded: number, total: number) => void) => Promise<BinaryContent>
  /** 项目内相对路径 → 可渲染地址（Markdown 图片用；不存在时返回 null）。 */
  resolveAssetUrl?: (path: string) => Promise<string | null>
  /** 打开项目内另一个文件（Markdown 相对链接、结构化块跳转）。 */
  onOpenFile?: (path: string) => void
  /** 打开外部链接。 */
  onOpenExternal?: (url: string) => void
  /** 复制文本；不提供时用 navigator.clipboard。 */
  copyText?: (text: string) => Promise<boolean>
  /** 语法高亮：返回可注入的 HTML；返回 null 表示不做高亮。 */
  highlightCode?: (code: string, language?: string) => string | null
}
