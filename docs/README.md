# 项目文档索引

Workbench 的文档按“公开使用文档”和“本地开发过程资料”分开管理。

## 目录分级

```text
docs/
├── README.md                 # 文档总索引
├── guides/                   # 面向贡献者和维护者的长期指南，可提交
│   ├── git-commit-format-cn.md
│   ├── windows-registry-policy.md
│   ├── yscene-user-guide.md
│   └── yworkbench-cli.md
├── reference/                # 稳定的技术接口和集成说明，可提交
│   ├── architecture.md       # 产品模块、Electron 分层和 AI 工作流
│   ├── remote-mobile-boundary.md # 移动端远程能力边界（三类裁决表）
│   ├── requirement-pool.md   # .yworkbench/requirements 需求池：文件格式、状态机与派发链路
│   ├── transcript-project-files.md # .yworkbench/transcripts 项目文件化转录
│   ├── yscene-protocol.md    # .yscene 场景协议：清单结构、坐标、校验、交互与降级
│   └── hooks/
│       ├── agent-hook-gateway.md
│       └── transcript-import-api.md
├── release/                  # 对外发布、构建和安装包说明，可提交
│   └── release-process.md
├── images/                   # README、文档和产品截图，可提交
├── gifs/                     # README 使用的动图，可提交
├── examples/                 # 可在工作台里直接打开的示例文件，可提交
│   └── yscene/               # .yscene 示例场景（含故意缺失的模块格子）
└── development/              # 开发过程资料，默认作为本地过程资料管理
    ├── visualizations/       # 轻量可视化运行框架和示例
    ├── plans/                # 需求、设计、优化和执行计划
    ├── decisions/            # 待确认或阶段性的技术决策
    ├── logs/                 # 安装、问题排查和历史记录
    └── superpowers/          # 过程型方案与临时规格
```

## 公开文档

### 指南

- [Git 提交信息格式](./guides/git-commit-format-cn.md)：提交标题和类型约定。
- [Windows 注册表写入约定](./guides/windows-registry-policy.md)：文件关联、`HKCU\Environment` 等写注册表行为的约束与验收清单。
- [YScene 用户指南](./guides/yscene-user-guide.md)：`.yscene` 场景清单的上手用法；字段与诊断码的规范源在 `skills/yscene/references/`。
- [yworkbench CLI 使用指南](./guides/yworkbench-cli.md)：Agent 运行时命令行的获取、`--env` 环境选择与常用命令。

### 技术参考

- [模块与架构说明](./reference/architecture.md)：产品模块、Electron 分层、AI 工作流和 Windows/WSL 边界。
- [YScene 场景协议](./reference/yscene-protocol.md)：`.yscene` 清单结构、JSONC 与 `$include` 分片、三套坐标、三层校验、交互白名单与降级规则。
- [需求池](./reference/requirement-pool.md)：`.yworkbench/requirements` 文件格式、状态机与 agent 派发链路。
- [项目文件化转录](./reference/transcript-project-files.md)：`.yworkbench/transcripts` 文件格式与解析入口，项目文件为权威来源。
- [移动端远程能力边界](./reference/remote-mobile-boundary.md)：LAN Remote 的产品定位与三类裁决表——只做不删除/不覆盖/不回滚电脑权威数据的第一类能力；写盘回滚类与删除类一律不做。
- [Agent Hook Gateway](./reference/hooks/agent-hook-gateway.md)：Agent 生命周期 Hook Gateway 说明。
- [Transcript Import API](./reference/hooks/transcript-import-api.md)：Transcript 导入接口说明。

### 发布

- [发布流程](./release/release-process.md)：Windows 构建、校验、版本和安装包发布检查项。

### 图片

产品截图统一放在 `docs/images/`，动图放在 `docs/gifs/`。README 当前引用的文件：

- 桌面端：`workbench-home.png`、`agents.png`、`ai-runtime.png`、`ai-gateway.png`、`sessions.png`、`transcript.png`、`ai-notifications.png`、`requirements.png`、`workspace.png`、`project-runner.png`、`ai-commit.png`、`learning.png`
- 手机端（Workbench Remote 实机截图）：`mobile-sessions.png`、`mobile-chat.png`、`mobile-projects.png`、`mobile-project-sheet.png`、`mobile-files.png`、`mobile-me.png`
- 动图：`gifs/browser-screenshot.gif`

`browser-integration.png`、`browser-screenshot.png`、`git-assistant.png`、`markdown-viewer.png` 以及 `gifs/git.gif`、`gifs/home.gif`、`gifs/transcript.gif` 目前未被 README 引用。

### 示例

`docs/examples/yscene/` 是 YScene 的可运行示例：`architecture.yscene` 看多模块合成、跨模块连线、悬停提示、详情面板、场景跳转，以及一个故意缺失的模块格子的局部错误表现；`pipeline.yscene` 看自动布局、分组、文本/Mermaid 模块与跨场景出口桩；`order-fulfillment.yscene` 是一份完整的订单履约业务案例，并与 `order-exception.yscene` 组成可往返跳转的正常/异常双场景。

## 开发过程资料

`docs/development/` 默认用于保存不应进入公开仓库的过程性资料。大部分内容仍保留在本地，便于继续追踪历史上下文，但不会作为正式项目文档发布。`visualizations/` 是一个例外，它提供可复用的静态可视化工作台，因此会随仓库一并维护。

新增文档时建议遵循以下规则：

- 面向用户、贡献者或发布流程的稳定说明，放入 `guides/`、`reference/` 或 `release/`。
- 只服务于当前需求、优化轮次、设计评审或问题排查的文档，放入 `development/`。
- 产品截图和演示素材放入 `images/`，不要混入开发计划目录。
