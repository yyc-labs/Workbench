/**
 * 包内文案兜底表。
 *
 * 共享组件不引宿主 i18n 实现（桌面是 messages 分片、手机是内联中文），
 * 只要求宿主注入 `t`。宿主没给的 key 落到这里，避免界面上出现裸 key。
 */
const DEFAULT_MESSAGES: Record<string, string> = {
  'filePreview.loading': '读取中…',
  'filePreview.loadFailed': '读取失败，请稍后重试。',
  'filePreview.retry': '重试',
  'filePreview.close': '关闭',
  'filePreview.copy': '复制',
  'filePreview.copied': '已复制',
  'filePreview.copyFailed': '复制失败',
  'filePreview.loadMore': '加载更多',
  'filePreview.truncatedHint': '已截断显示。',
  'filePreview.unsupported': '这个文件类型暂不支持在手机上预览，请到电脑上查看。',
  'filePreview.unsupportedKind': '这个文件不是文本或可预览媒体，请到电脑上查看。',
  'filePreview.sizeLimit': '文件太大，手机端不做预览。',
  'filePreview.binaryProgress': '正在读取 {loaded} / {total}',
  'filePreview.imageLoadFailed': '图片加载失败。',
  'filePreview.imagePending': '图片还在读取中…',
  'filePreview.pngTooLarge': 'PDF 太大，手机端不做预览。',
  'filePreview.pdfLoading': '正在渲染 PDF…',
  'filePreview.pdfPage': '第 {page} / {total} 页',
  'filePreview.pdfFailed': 'PDF 渲染失败，请到电脑上查看。',
  'filePreview.codeWrap': '换行',
  'filePreview.codeNoWrap': '不换行',
  'filePreview.lineCount': '{count} 行',
  'filePreview.csvRows': '{count} 行 × {columns} 列',
  'filePreview.markdownPreview': '预览',
  'filePreview.markdownSource': '源码',
  'filePreview.layoutFit': '适应宽度',
  'filePreview.zoomIn': '放大',
  'filePreview.zoomOut': '缩小',
  'filePreview.zoomReset': '复位',
  'filePreview.sourceEmpty': '这个文件是空的。',
  'filePreview.fontSize': '字号 {percent}%',
  'codeMarkdown.rendering': '正在渲染图表…',
  'codeMarkdown.unknownRenderError': '图表渲染失败。',
  'codeMarkdown.mermaidContextExpand': '查看大图',
  'codeMarkdown.copy': '复制',
  'codeMarkdown.copied': '已复制',
  'codeMarkdown.copyFailed': '复制失败',
  'codeMarkdown.expand': '放大查看',
  'codeMarkdown.svgToggleHint': '点击切换源码与渲染',
  'codeMarkdown.svgRenderFailedFallback': 'SVG 无法渲染，已按源码显示。',
}

function format(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in params ? String(params[key]) : match))
}

/** 宿主 t 优先，未命中（返回 key 本身或空串）时用包内默认文案。 */
export function translateWithDefaults(hostTranslate: ((key: string, params?: Record<string, string | number>) => string) | undefined, key: string, params?: Record<string, string | number>): string {
  const fromHost = hostTranslate?.(key, params)
  if (fromHost && fromHost !== key) return fromHost
  const template = DEFAULT_MESSAGES[key]
  return template ? format(template, params) : key
}
