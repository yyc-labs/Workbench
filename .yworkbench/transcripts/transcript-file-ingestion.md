---
title: 转录文件化地基实施记录
source: qoder-desktop
---

## 摘要

- 外部工具改为向 `.yworkbench/transcripts/*.md` 直接落盘，项目文件成为转录的权威来源
- 解析复用现有 `buildTranscriptSession`，标准 md 链接在入库前解包为 `path:line` 纯文本
- 目录 watcher 仿 run-tasks 配置监听，落盘即重扫、删文件即删记录

## 轮次 1 · 文件约定与 shared 层

约定 `<slug>.md` 的 frontmatter 只取三个标量键，正文是通用 CommonMark：

```markdown
---
title: 重构会话记录
source: claude-code
capturedAt: 2026-11-20T10:00:00Z
---
```

核心实现在 [src/core/shared/transcript/transcript.projectFiles.ts:48](src/core/shared/transcript/transcript.projectFiles.ts)，其中链接解包 `normalizeProjectFileLinks` 在 [src/core/shared/transcript/transcript.projectFiles.ts:129](src/core/shared/transcript/transcript.projectFiles.ts)——必须先于 `buildTranscriptSession` 执行，否则 transcript-ref 重写会产生嵌套坏链。

## 轮次 2 · 主进程扫描与监听

扫描器逐文件解析、稳定 id 幂等入库，见 [src/core/electron/main/transcript/transcriptFileScanner.ts:51](src/core/electron/main/transcript/transcriptFileScanner.ts)；目录监听器 [src/core/electron/main/transcript/transcriptFilesWatcher.ts:14](src/core/electron/main/transcript/transcriptFilesWatcher.ts) 在 transcripts 目录未创建时退级监听 `.yworkbench` 根，500ms 去抖后触发单项目重扫。

```ts
// index.ts 装配（节选）
const transcriptFilesWatcher = new TranscriptFilesWatcher((projectPath) => {
  void transcriptService
    .rescanProjectTranscriptFiles(projectPath)
    .then((summary) => {
      if (summary?.changed) emitTranscriptFilesChanged(summary)
    })
})
```

## 轮次 3 · 渲染层联动

`transcriptSlice.rescanTranscriptFiles` 支持按 projectId 限定范围，进入转录页与点刷新都会触发；`transcript:files-changed` 事件到达时自动重拉列表，见 [src/core/renderer/stores/appStore.transcriptSlice.ts:194](src/core/renderer/stores/appStore.transcriptSlice.ts)。

## 数据流

<svg viewBox="0 0 760 150" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" fill="#7a8699"/>
    </marker>
  </defs>
  <g font-family="sans-serif" font-size="13" text-anchor="middle">
    <rect x="10" y="45" width="150" height="52" rx="10" fill="#eef3fa" stroke="#8aa6c8"/>
    <text x="85" y="67" fill="#33475b">外部工具落盘</text>
    <text x="85" y="85" fill="#6b7c93">.yworkbench/*.md</text>
    <rect x="210" y="45" width="150" height="52" rx="10" fill="#eef3fa" stroke="#8aa6c8"/>
    <text x="285" y="67" fill="#33475b">watcher 去抖</text>
    <text x="285" y="85" fill="#6b7c93">500ms · 目录级</text>
    <rect x="410" y="45" width="150" height="52" rx="10" fill="#e8f0e8" stroke="#88a98a"/>
    <text x="485" y="67" fill="#33513a">scanner 解析入库</text>
    <text x="485" y="85" fill="#6b7c93">frontmatter → session</text>
    <rect x="610" y="45" width="140" height="52" rx="10" fill="#f7f0e4" stroke="#c0a06a"/>
    <text x="680" y="67" fill="#5a4a2a">renderer 刷新</text>
    <text x="680" y="85" fill="#6b7c93">files-changed</text>
    <path d="M160 71H210" stroke="#7a8699" stroke-width="1.6" marker-end="url(#ar)"/>
    <path d="M360 71H410" stroke="#7a8699" stroke-width="1.6" marker-end="url(#ar)"/>
    <path d="M560 71H610" stroke="#7a8699" stroke-width="1.6" marker-end="url(#ar)"/>
  </g>
</svg>

## 后续待办

- 可读性四步：轮次卡片流 → 目录锚点 → 代码块强化 → 摘要提炼
- 约定说明见 [docs/reference/transcript-project-files.md:1](docs/reference/transcript-project-files.md)
