---
name: auto-git-commit
description: 在对话结束时自动执行 Git 提交。适用于需要高频、小步、可追踪提交的开发流程。触发方式：用户提到“自动提交”“提交当前改动”“结束后提交”等意图时使用。
---

# Auto Git Commit

用于在当前仓库快速完成一次标准化提交，默认行为是：
- 仅在有变更时提交
- 自动生成中文提交信息（`fix|feat|style|chore`）
- 可追加小点说明（`-m` 多段消息）

## AI 生成通道（与 App 的 Auto Commit 设置同源）

开启 `-UseAi` 且未显式传参时，脚本直接读取 App「Auto Commit」的配置：

- 通道取设置里的 `generation channel`：`API script`（OpenAI 兼容 profile）或 `local agent`（以无头模式一次性调用本机已装的 CLI，只借用其推理输出，不进入交互会话）。
  内置无头入口：claude / codebuddy / qodercli 用 `-p`、codex 用 `exec`、grok 用 `-p <prompt>`、opencode 用 `run`；前四家的提示词走 stdin（避免 Windows `.cmd` 垫片截断多行参数），只读 stdout。
  自定义命令按 `命令 <prompt>` 直传，需自行保证是无头、可接受多行参数的形状。
- 模型与 Key 取当前激活 profile；Key 按 App 相同的方案从 `project-launcher-config.json` 的 `secretVault` 解密（需要 pwsh 7），密钥不落盘、不进命令行。
- 配置文件默认探测 `%APPDATA%\Workbench` 与 `%APPDATA%\workbench` 下的 `project-launcher-config.json`（取较新者），可用 `-AppConfig <path>` 或环境变量 `AI_COMMIT_APP_CONFIG` 指定。

覆盖优先级：显式参数 > App 配置 > 环境变量（`AI_COMMIT_*`，保留旧的 CI 用法）。

显式参数：`-Channel script|agent`、`-ApiBaseUrl`、`-ApiKey`、`-Model`、`-Agent`（可写自定义命令）、`-AgentModel`、`-MaxBullets`。

## 使用步骤

1. 在仓库根目录执行脚本：
   `pwsh -File skills/auto-git-commit/scripts/auto_commit.ps1 -All -UseAi`
2. 如需指定类型与标题：
   `pwsh -File skills/auto-git-commit/scripts/auto_commit.ps1 -All -Type fix -Subject 修复启动白闪`
3. 如需追加 bullet 说明：
   `pwsh -File skills/auto-git-commit/scripts/auto_commit.ps1 -All -Type feat -Subject 完善多链接展示 -Bullet "appStore: processUrls 从单值改为数组" -Bullet "新增 UrlPopover 组件"`
4. 如需 AI 分批计划（PowerShell）：
   `pwsh -File skills/auto-git-commit/scripts/auto_commit.ps1 -All -UseAi -Split -SplitDryRun`

## 输出不达标时

- 不再因为「不是严格 JSON / 少了某个字段」直接丢弃：非 JSON 文本会按 conventional 标题与 `- ` 要点兜底解析，JSON 缺字段则逐字段回落。
- 拿不到可用中文标题时，仍会打印一份草案（`Commit message:` 块）并以「需要审阅」失败退出：在 App 里可从失败接管卡选择/修改后手动提交；命令行可改用 `-Subject` / `-Bullet` 重跑，或直接复制草案自行提交。

## 参数说明

- `--type`：`fix|feat|style|chore|refactor|docs|debug`，默认自动推断
- `--subject`：提交标题（不含前缀），默认优先使用 AI/小点总结生成，最后才回退到文件数兜底
- `--bullet`：可重复，用于追加多段小点说明
- `--all`：执行 `git add -A`（默认仅添加已跟踪文件 `git add -u`）
- `--include-untracked`：添加未跟踪文件（`git add .`）
- `--dry-run`：仅输出将要执行的提交信息，不真正提交
- `--split`：启用“先规划后执行”的文件级分批提交（PowerShell 脚本）
- `--split-dry-run`：只生成并输出分批计划，不执行 commit
- `--split-max-batches`：限制分批数量（默认 4）

## 提交格式约定

脚本输出提交标题遵循：
`<type>:<中文简述>`

当传入 `--bullet` 时，会用多段 `-m` 追加：
- `- xxx`
- `- yyy`

## 注意事项

- 该 skill 负责“自动执行提交命令”，不负责强制平台“每次对话必定自动触发”。
- 若要达到“每轮结束自动提交”，可在你的外层工作流/包装脚本里固定调用本脚本。
- 提交前请确认不会误提交敏感文件。
- 分批提交 Phase 1 为文件级策略：同一文件只会出现在一个批次里。
