# 转录导入任务（transcript-import）

## 任务

把「本次会话」的内容总结成一份 Markdown 转录，通过 `yworkbench transcript import` 写入目标项目的转录库。不依赖 HTTP 网关，不拼 shell 变量。

## 步骤

### 1. 确认目标项目

`--project` 传项目绝对路径即可（CLI 以路径为权威，不查 Workbench 注册表）。前提是该目录下存在 `.yworkbench/`——没有说明项目尚未被 Workbench 初始化，CLI 会报 `state.rejected`，此时暂停并请用户确认。

### 2. 撰写总结正文

写成 Markdown 文件（下一步用 `--file` 提交）：

- 建议包含：任务目标、关键决策、重要改动（文件/命令）、遗留问题与下一步。
- 语言与本次会话保持一致。
- 不要自己写 frontmatter（title/source 元数据由 CLI 生成）。

正文里提到项目文件时，**一律用「项目根目录的相对路径 + 行号」写成纯文本**（不要用反引号或代码块包裹），CLI 会归一化为可点击链接：

- ✅ 正确：src/core/renderer/pages/detail/useGitWorkflowRunner.ts:307
- ✅ 正确（不带行号时须独立成一行且含目录）：src/core/renderer/pages/detail/useGitWorkflowRunner.ts
- ❌ 错误（文件系统绝对路径）：C:\tools\ide-electron\src\core\renderer\App.tsx:138
- ❌ 错误（只写文件名）：App.tsx:138
- ❌ 错误（顶层根文件无行号）：package.json
- ❌ 错误（用反引号/代码块包住）：`src/core/renderer/App.tsx:138`

要点：路径从项目根写全，不要用 `..` 上跳；省略行号时路径须独立成一行且至少含一层目录；项目根下的顶层文件必须带行号才能识别（package.json:1 可以，单独一行 package.json 不行）。

### 3. 提交导入

先把正文写到临时文件，再执行（避免 shell 转义问题）：

    yworkbench transcript import --project "<项目绝对路径>" --file "<临时md路径>" --title "<总结标题>" --source-label "agent" --json

- 正文也可用 `--stdin` 管道传入（此时标题缺省为 `transcript`，建议显式给 `--title`）。
- 同名冲突默认报错退出；用户明确要求时再用 `--on-conflict new`（追加序号）或 `--on-conflict replace`（旧文件备份为 `*.backup-<ts>.md`）。
- WSL 项目加 `--env wsl:<distro>`，`--project`/`--file` 传 Windows 风格路径由 CLI 折算。

### 4. 汇报结果

- 成功：`--json` 信封 `ok:true`，`data.filePath` 为写入的转录文件路径，报告 title 与该路径。
- 失败：原样报告信封 `error.code` 与 `error.message`，最多重试一次，仍失败则停止并说明原因。退出码：0 成功 / 1 业务失败 / 2 用法错误 / 3 环境问题 / 130 中断。
