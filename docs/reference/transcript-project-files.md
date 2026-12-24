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
- 引用用标准 `[path:line](path)` 链接（行号也允许直接写在链接目标尾部，如 `[orchestrator.py:122](runs/orchestrator.py:122)`，解析时从路径剥掉）；整段包在反引号里的项目路径（如 `` `src/app.ts:12` ``）解析时连反引号一起去掉并转成引用链接，夹杂其他内容的行内代码与 ``` 围栏代码块保持原样；内嵌 `<svg>` 由 md 预览的 remarkInlineSvg 渲染；` ```svg ` 围栏块默认渲染成画面，右键在「渲染 ⇄ 源码」间切换（`code.markdown.tsx` 的 MarkdownSvgCodeBlock）。
- 首次扫描（启动或页面重扫）会自动创建目录并落盘 `README.md`（`buildTranscriptReadmeContent`），就近向外部工具说明本约定；`README.md` 本身不会被导入为转录记录。

## 解析链路

0. **统一契约** `shared/markdownFileLinkRef.ts`：链接书写变体的唯一解析入口——行号优先级（label 尾 `:行号[:列]` → target `#L行号` 片段 → target 路径尾 `:行号[:列]` → 第 1 行）、`splitFileLinkTarget`（剥 query/片段/行号后缀）、`extractTranscriptRefHref`（存量嵌套链接救援）、`containsLinkSyntax`（嵌套残留串识别）。摄取层与渲染层都从这里取结果，**以后新增书写变体只改这一个文件**。
1. `shared/transcript/transcript.projectFiles.ts`：frontmatter 拆分；`normalizeProjectFileLinks` 把指向项目内真实文件的链接解包为 `path:line` 纯文本（跳过代码围栏、图片、外链；target 带 `:行号` 的也会剥离后命中并解包），避免与 `transcript-ref://` 重写产生嵌套坏链。
2. `main/transcript/transcriptFileScanner.ts`：先确保目录存在并落盘 `README.md` 约定说明；逐文件解析 → 现有 `buildTranscriptSession` 生成 `sourceType: 'project-file'` 会话 → 写入 userData 索引；内容未变跳过写盘；文件消失删除记录。
3. `main/transcript/transcriptFilesWatcher.ts`：仿 `RunTaskConfigWatcher`，监听 `.yworkbench/transcripts`（不存在则退级监听 `.yworkbench`），500ms 去抖触发单项目重扫。
4. IPC：启动全量扫描 + 打开转录页/点刷新调用 `transcript:rescan-files`（可带 projectId 限定范围）；变化后主进程推送 `transcript:files-changed` → 渲染层重拉列表。
5. 渲染层（`renderer/lib/markdownProjectFileLink.ts` + `code.markdown.tsx` 的 `a` 组件）：转录页、代码页转录 md 预览与 AI 对话正文在显示时把句中 `path[:line]` 纯文本（含被第 1 步拍平的存量内容）经 `statProjectFile` 校验后转成 `transcript-ref://inline/<path>/<line>` 可点引用；三处都开启 `includeInlineCode`——反引号里整段就是一个路径的行内代码（如 `` `src/app.ts:12` ``）会去掉反引号转成同款引用胶囊，夹杂其他内容的代码段保持代码样式。转录页点击在右侧「代码查看」第三列打开整份文件并定位到行（列可拖宽、可收起，收起后轨道按钮唤出卡片）；代码页 md 预览（主编辑区与右侧工作区文件面板）默认按转录渲染，预览工具条的「恢复原样」可切到原始 Markdown 按普通 code 逻辑渲染（点击跳磁盘当前文件，再点「按转录渲染」切回），转录渲染下点击引用在右栏工作区打开只读快照面板（`kind: 'snapshot'`，复用只读文件预览逻辑、不读磁盘当前文件），右键链接卡片的「在工作区打开」走同一快照入口、「内容区切换文件」把主编辑区切到磁盘当前文件；右键选择打开方式即保存为全局默认模式（`localStorage`，跨项目/重启生效，当前项带勾选），之后左键点击项目链接按该模式执行；只读快照面板与转录「代码查看」共用字号偏好（右键菜单 / Ctrl+滚轮，md 与代码各一份）并像主编辑区一样渲染 md frontmatter 元信息卡片；代码页 md 预览点击直接在编辑器打开并 reveal 到行，AI 对话页正文（`pages/agent/useAgentBodyFileLinks.ts`，同一套 token 规则 + 存在性缓存与流式防抖）点击切到右 rail「工作区文件」并预览该文件。行号/路径变体与嵌套救援均走第 0 步的统一契约，入库数据不变。
6. **代码引用快照**（`main/code-snapshot/`）：扫描落盘一条 `project-file` 会话后，`onProjectFileSession → seedSession` 只把未抓过的引用登记成 pending，真正读盘由后台队列完成（全局并发闸 8、单趟 500、防抖 250ms、跨重启续跑）。快照按内容寻址存 `userData/code-snapshots/objects/`，元数据存同目录 `snapshots.db`，关联键是 `refKey = FNV-1a(sessionId + 相对路径 + 行锚点 + 同锚点序号)`——**正文里不写任何快照 ID**。git 项目走「HEAD 基线对象 + 文本 patch」，patch 重放校验不过或反而更大就退化成整文件对象；非 git 项目直接整文件对象。

## 已知边界

- 单文件解析失败只跳过该文件；某项目扫描异常不阻断其他项目。
- watcher 是尽力而为（网络盘/WSL UNC 可能失效），兜底为页面打开与刷新时的主动重扫。
- 打开引用时优先读快照；快照缺失/损坏/未抓则回退工作区实时文件，并在「代码查看」列里标出来源（快照 · 日期 / 实时文件 / 待抓取 / 不参与快照 / 快照不可读）。代码查看列只在能放下三列的宽视口（≥1080px）常驻，更窄时引用退回浮层面板；面板只在「该有快照却没有」（未抓 / 待抓 / 抓取失败 / 对象已丢）时提供「立即补抓」，已定格的快照没有覆盖入口 —— 要重来只能在设置页清空该项目快照后重扫。
- 快照目录整体可删：删掉 `userData/code-snapshots` 后转录与引用照常打开（全部走实时回退），不会报错。
- 图片/PDF/音视频/docx、`.yworkbench/run-tasks` 自身、超大与非文本文件不参与快照（`skipReason` 记原因）；跨设备迁移需在「设置 · 转录库 · 代码引用快照」手动导出/导入，快照不随仓库走。
- 抓取与读取全程只跑 `git rev-parse` / `git cat-file` 等只读命令，绝不 `add`/`commit`/`checkout`/`apply`/`stash`，不碰用户工作区与暂存区。
