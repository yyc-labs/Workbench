# 项目文件化转录（.yworkbench/transcripts）

外部工具（agent、脚本、编辑器）把会话记录直接写成项目内的 Markdown 文件，应用负责发现、解析并纳入转录库。**项目文件是权威来源**，userData 只缓存解析结果；删除文件即删除记录。HTTP 网关注入（见 `hooks/transcript-import-api.md`）继续保留，两条入口并存。

## 文件约定

```
<项目根>/.yworkbench/transcripts/<slug>.md
```

- `<slug>`：`[A-Za-z0-9][A-Za-z0-9._-]{0,79}`，对应记录稳定 id `ts-file-<slug>`（重扫幂等、改名视为新增+删除）。
- 文件是**合法的通用 Markdown**，任何工具/渲染器都能直接阅读：

```markdown
---
title: 重构会话记录
source: claude-code
capturedAt: 2026-11-25T10:00:00Z   # 或 epoch 毫秒
---

## 轮次 1

修改见 [src/app.ts:12](src/app.ts) 与 [src/utils/math.ts](src/utils/math.ts#L45)。

<svg viewBox="0 0 200 120">…</svg>
```

- frontmatter 仅识别三个标量键：`title`（缺省回退正文首个 `#` 标题，再回退 slug）、`source`（来源标注）、`capturedAt`（保留兼容，不再要求工具书写）。
- 记录时间由应用按文件系统时间派生（新建取 birthtime，回退 mtime），外部工具无需生成时间字段。
- 引用用标准 `[path:line](path)` 链接；内嵌 `<svg>` 由 md 预览的 remarkInlineSvg 渲染。
- 首次扫描（启动或页面重扫）会自动创建目录并落盘 `README.md`（`buildTranscriptReadmeContent`），就近向外部工具说明本约定；`README.md` 本身不会被导入为转录记录。

## 解析链路

1. `shared/transcript/transcript.projectFiles.ts`：frontmatter 拆分；`normalizeProjectFileLinks` 把指向项目内真实文件的链接解包为 `path:line` 纯文本（跳过代码围栏、图片、外链），避免与 `transcript-ref://` 重写产生嵌套坏链。
2. `main/transcript/transcriptFileScanner.ts`：先确保目录存在并落盘 `README.md` 约定说明；逐文件解析 → 现有 `buildTranscriptSession` 生成 `sourceType: 'project-file'` 会话 → 写入 userData 索引；内容未变跳过写盘；文件消失删除记录。
3. `main/transcript/transcriptFilesWatcher.ts`：仿 `RunTaskConfigWatcher`，监听 `.yworkbench/transcripts`（不存在则退级监听 `.yworkbench`），500ms 去抖触发单项目重扫。
4. IPC：启动全量扫描 + 打开转录页/点刷新调用 `transcript:rescan-files`（可带 projectId 限定范围）；变化后主进程推送 `transcript:files-changed` → 渲染层重拉列表。

## 已知边界

- 单文件解析失败只跳过该文件；某项目扫描异常不阻断其他项目。
- watcher 是尽力而为（网络盘/WSL UNC 可能失效），兜底为页面打开与刷新时的主动重扫。
