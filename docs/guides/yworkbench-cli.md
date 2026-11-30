# yworkbench CLI 使用指南（人向）

`yworkbench` 是 Workbench 的 Agent 运行时命令行：给编码 Agent（Claude Code、Codex 等）安装/检查 Skill、校验 `.yscene` 场景文件、导入会话转录、诊断环境。协议与错误码的规范源在 `skills/yscene/references/` 与 `src/core/shared/yworkbenchContract.ts`，本文只讲怎么用，不重复字段定义。

## 获取命令

```bash
npm install -g yworkbench    # 需要 Node.js ≥ 22.5
```

装完在任何新终端里直接 `yworkbench --version` 即可。CLI 自带 Skill 源（包内 `skills/`），不依赖 Workbench 是否安装、是否在运行，也不需要再注册启动器或改 PATH。

公共包不可用时（未发布、离线、公司内网拦 registry），改用 Workbench 随包的那一份：设置页「Agent 能力」→「终端 CLI」里的第一条命令，形如

```powershell
npm install -g "C:\Users\<you>\AppData\Local\Programs\Workbench\resources\yworkbench"
```

这是同一个 npm 包目录（`package.json` + `dist/` + `skills/`，由 `script/yworkbench-build.mjs` 在打包时组装到 `out/yworkbench`，并由 electron-builder 放进 `resources/yworkbench`），安装路径与 PATH 仍由 npm 负责；随包副本刻意去掉了 `scripts`，否则 `npm install` 会在目标机器上尝试重建仓库。两条路装出来的是同一个 CLI。

WSL 终端要用同一个 CLI，就在发行版里再装一次：`npm install -g yworkbench`（该发行版内需 Node ≥ 22.5）。从 Windows 侧跨环境操作仍然用 `--env wsl:<distro>`，它经 wsl.exe 访问目标文件系统，不要求发行版里装了 CLI。

升级：`npm update -g yworkbench`。源码在本仓库 `packages/yworkbench/`，构建脚本 `script/yworkbench-build.mjs`（`npm run build:cli`），发布 `npm run publish:cli`。

## 环境选择

所有涉及文件的操作都通过 `--env` 指定文件系统环境：

| 值 | 含义 |
|---|---|
| `auto`（缺省） | 当前进程所在环境 |
| `windows` | Windows 宿主 |
| `wsl:<distro>` | 指定 WSL 发行版（仅 Windows 宿主可跨） |

Windows 风格路径与 WSL 路径会自动互译，例如 `--env wsl:Ubuntu` 时传 `D:\proj\a.yscene` 会落到 `/mnt/d/proj/a.yscene`。

## 常用命令

```
yworkbench scene validate <file…>        # 校验 .yscene（含 $include 与资源存在性）
yworkbench scene init <file.yscene>      # 生成最小合法模板
yworkbench scene docs [topic]            # 输出 Agent 向协议参考（protocol/manifest-schema/diagnostic-codes/examples）

yworkbench skill list                    # 内置 Skill 清单
yworkbench skill status [id]             # 安装状态机视图（--agent/--scope/--project 定位目标组合）
yworkbench skill install <id> --agent <a>
yworkbench skill update [id] / uninstall <id> / cleanup <id> / diff <id>

yworkbench transcript import --project <abs> --file <md> --title <t> --source-label <s>
yworkbench doctor [--deep]               # 环境体检；quick 供 Agent 修改文件前后随手跑
```

## JSON 输出与退出码

加 `--json` 后 stdout 只有单一 JSON 对象（错误也是），适合 Agent/脚本消费；人类文本走 stderr。

| 退出码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 业务失败（校验不通过、状态机拒绝） |
| 2 | 用法错误（参数、agent 歧义、项目根不唯一） |
| 3 | 环境错误（WSL 不可用、manifest 损坏、node 缺失） |
| 130 | SIGINT 中断 |

信封带 `cliVersion / schemaVersion / diagnosticContractVersion`：应用升级不改变诊断协议；Skill references 按 `diagnosticContractVersion` 标注适用范围。

## 与 GUI 的关系

- 场景渲染、转录管理仍在 Workbench 里；CLI 与 GUI 共用同一套校验/安装实现，结果一致。
- 设置页「Agent 能力」面板展示 Skill × 环境矩阵，「终端 CLI」区给出随包离线安装、`npm install -g yworkbench` 与 `yworkbench doctor --deep --json` 的一键复制入口；随包副本缺失或残缺时该行下方直接说明缺什么。动作按钮与「复制终端命令」都对应本文命令。
- 受保护状态（modified / newer / foreign / partial_uninstall）在 GUI 与 CLI 中同样拒绝隐式覆盖，需要显式 `--force` 或终端处理。
