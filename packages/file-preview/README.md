# workbench-file-preview

桌面工作台与手机远程端共用的文件预览面。**同一套** Markdown 图表栈（Mermaid / box 表格 / box 流程图 / 架构图 / 内联 SVG）、代码视图、CSV、图片缩放、PDF 渲染。

## 设计约束

- 不 import 宿主的 Electron / Capacitor / i18n / electronAPI。所有平台能力通过 `FilePreviewProvider` 注入的 `FilePreviewServices` 提供，能力缺失时对应入口降级。
- 样式只依赖 `--color-*`（深浅色）与包内 `--fpv-*` 别名；宿主在自己的全局 CSS 里定义 token 即可。

## 用法

```tsx
import { FilePreviewPanel, FilePreviewProvider, extensionOf, type PreviewFile } from 'workbench-file-preview'

const services: FilePreviewServices = {
  t: (key) => key,          // 未覆盖的 key 落回包内中文兜底
  theme: 'dark',
  readText: (path, offset) => fetchTextChunk(path, offset),
  readBinary: (path, onProgress) => fetchWholeFile(path, onProgress),
  resolveAssetUrl: (relativePath) => fetchImageAsDataUrl(relativePath),
  highlightCode: (code, language) => prismHighlight(code, language),
}

<FilePreviewProvider services={services}>
  <FilePreviewPanel file={file} onClose={close} />
</FilePreviewProvider>
```

`file.kind` 可以是明确类型（`image` / `pdf` / `markdown` / `csv` …），也可以给 `'code'` 让 `src/viewers/registry.ts` 按扩展名判定。

## 样式

宿主侧需要把包内样式接进自己的全局 CSS（手机端 `mobile/src/styles/app.css` 是范例）：

```css
@source "../../../packages/file-preview/src";
@import "../../../packages/file-preview/src/file-preview.css";
```

## 与桌面的关系（当前状态）

本轮**只有手机端**消费这个包，桌面仍用 `src/core/renderer/pages/code/**` 里的自有实现，两处逻辑同源但文件是两份拷贝。桌面接入时按仓库既有做法改成薄 shim（`export { X } from '../../../../packages/file-preview/src/...'`），把桌面的 i18n / `yyc-file` 地址 / Monaco 高亮通过 `FilePreviewServices` 注进去即可，届时两边才真正单源。

迁移来源对照：

| 包内文件 | 桌面来源 |
|---|---|
| `src/markdown/boxTables*` / `inlineSvg` | `pages/code/code.markdownBoxTables.*` / `code.markdownInlineSvg.ts` |
| `src/markdown/{BoxDiagram,FlowDiagram,ArchitectureDiagram,structuredBlocks,visibility}` | `pages/code/code.markdown{BoxDiagram,FlowDiagram,ArchitectureDiagram,StructuredBlocks,Visibility}.tsx` |
| `src/markdown/{MermaidBlock,mermaid.config,mermaid.sanitize}` | `pages/code/code.markdownMermaid*` |
| `src/markdown/MarkdownView.tsx` | `pages/code/code.markdown.tsx` + `MarkdownPreviewSurface.tsx`（宿主差异层重写） |
| `src/viewers/CsvView.tsx` + `csvParser.ts` | `pages/code/viewers/FileCsvViewer.tsx` + `csvParser.ts` |
| `src/file-preview.css` | `styles/parts/code-markdown.{base,code-blocks,diagrams}.css` + `modal-transcript.css` 的通用表格/图片排版 |