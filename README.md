# Workbench

> 为 AI 编程打造的本地开发工作台


![Platform](https://img.shields.io/badge/platform-Windows-0078D4) ![Electron](https://img.shields.io/badge/Electron-42-47848F) ![License](https://img.shields.io/badge/license-MIT-green)

![Workbench 主界面](./docs/images/workbench-home.png)

**Workbench 既承载所有 AI Agent，也内置了自己的 Agent —— 它为 AI 编程提供一个运行的地方。**

它是一个围绕本地项目组织的桌面工作台：内置本地 Agent、AI Runtime、终端、Git、需求、会话记录与文档在同一界面中协作，让 AI 辅助开发拥有一个统一的工作上下文。

[架构文档](./docs/reference/architecture.md) · [Releases](https://github.com/yyc-labs/Workbench/releases) · [反馈 Issue](https://github.com/yyc-labs/Workbench/issues)

---

## 什么是 Workbench?

AI Agent（无论是终端里的 CLI 还是桌面应用）让 AI 直接参与编码，但它们运行时，你的注意力散落在各个窗口之间：

```text
  终端窗口        编辑器         Git 客户端      文档 / 浏览器
  Agent 输出      查看改动        提交代码        查资料
       ↘             ↓              ↓            ↙
       
                       注意力被反复打断
```

真正的问题不是「窗口太多」，而是：

> **Agent 的工作过程没有统一的工作上下文。**

Agent 改了哪些文件？哪次会话讨论过这个方案？开发服务起来了吗？答案分散在每个工具里。

## Workbench 的答案

**围绕项目组织 AI 编程，而不是围绕终端。**

以「项目」为中心，把 AI 基础设施、开发环境和历史记录收敛到一个桌面应用：

```text
                     Workbench
                         │
       ┌─────────────────┼─────────────────┐
       ↓                 ↓                 ↓
   AI 基础设施        开发工作区          桌面集成
       │                 │                 │
   内置本地 Agent     编辑器 / 文件       系统托盘
   AI Runtime        终端 / 运行         全局快捷键
   模型中枢          Git / AI 提交       消息通知
   Transcript        需求 / 会话 / 学习   多窗口
       │                 │
       └─────────────────┬─────────────────┘
                         ↓
                    项目 Project
                         ↓
                   会话与项目历史
```

## 它和 AI Code Editor 有什么不同？

Workbench 不是另一个 Cursor，也不是又一个 AI Agent 封装：

| | AI Agent<br>(CLI / 桌面应用) | AI Code Editor<br>(Cursor 等) | Workbench |
| --- | --- | --- | --- |
| 形态 | 独立运行的 Agent | 内嵌 AI 的编辑器 | 承载 Agent 的桌面工作台 |
| Agent 在哪运行 | 各自的终端或窗口 | 编辑器内置 | 内置本地 Agent + 集成终端里的外部 Agent |
| 多个 Agent 共存 | 各自独立 | 通常单一内置 | 同一界面管理多种 AI Agent，会话统一回看 |
| 会话沉淀 | 散落的本地文件 | 工具内会话 | Transcript 项目历史 + 会话页聚合 |
| 角色 | 引擎 | 引擎 + 编辑器 | **引擎的运行环境，自带一个引擎** |

> Workbench 不替代你的 AI Agent —— 它为它们提供一个运行的地方，也随时可以自己上手。

---

## 核心能力

### AI 基础设施

**内置本地 Agent** —— 不依赖任何外部 CLI 的 ReAct Agent：按项目发起对话，工具调用（读写文件、终端命令、搜索、图片输入、内置浏览器）以运行组形式在工作过程里折叠展示；写操作有校验、审批与撤销，长会话自动压缩上下文；支持多 run 并行、子 Agent 委派与发送队列。

![内置本地 Agent](./docs/images/agents.png)

**AI Runtime** —— 按项目配置并一键启动外部 AI Agent CLI（Claude Code、Codex、codebuddy 等），支持并行运行多个 AI Coding 会话。Runtime Profile 显式区分 Windows Native 与 WSL 执行路径；Agent 运行在集成终端面板中，支持 tmux 会话恢复、进程状态与运行诊断。

![AI Runtime](./docs/images/ai-runtime.png)

**模型中枢** —— 统一 Provider 配置：AI 网关、Claude、Codex、本地 Agent 与 AI 提交共用一份模型参数（名称、协议、Base URL、API Key、模型），只填一次，保存时派发到各系统的底层配置；一个本地端点接入所有模型，提供 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses 三种协议入口，在不同 Agent 工具之间切换模型无需改动工具配置。

![模型中枢](./docs/images/ai-gateway.png)

**会话页** —— 自动聚合本机各 Agent CLI 的历史会话（Claude Code、Codex、codebuddy、Qoder、Grok 等），按项目回溯每一轮对话与改动；支持将会话上下文打包转交（Handoff）给另一个 Agent 续聊，转交记录与来源会话双向跳转。

![会话页](./docs/images/sessions.png)

**Agent Hooks + Transcript** —— 把短暂的 Agent 会话变成可回溯的项目历史：

```text
Agent 会话
 ├── 进程输出 / tmux 捕获
 ├── Hook 生命周期事件（会话开始/结束、权限请求等 20+ 种）
 └── 手动 Markdown / 外部文件导入
          ↓
      Transcript
          ↓
    可回溯的项目历史
```

昨天让 Agent 干了什么、改了哪些地方、为什么这么改——按项目回溯，会话内容与代码双向跳转（正文里的 `path:line` 引用可点击定位），并可生成分享快照。

也可以随时按下 **Ctrl + Shift + L**：Workbench 会向当前聚焦的 Agent 终端粘贴一条提示词，Agent 自动获取 skill、总结本次会话并导入转录库——无需手动整理，每个 Agent 都能自己完成会话沉淀。

![Transcript 会话记录](./docs/images/transcript.png)

任务完成或需要确认时，桌面通知与飞书会实时收到提醒，点击通知可直接跳到对应会话。

![AI 消息通知](./docs/images/ai-notifications.png)

### 开发工作区

**需求页** —— 项目的需求以 Markdown 卡片管理：状态、优先级、排期一屏切换；正文里可直接引用项目文件与图片附件；「生成通道」支持本机 Agent、内置 Agent 或 AI 预填，把需求整理成结构化提示词后一键派发到 Agent 会话执行。

![需求页](./docs/images/requirements.png)

**集成开发工作区** —— 文件树、Monaco 编辑器（TextMate 语法）、Markdown 预览（GFM / Mermaid / KaTeX / 滚动同步 / 分栏），图片、视频、CSV、HTML、PDF、Word 直接预览。

![集成开发工作区](./docs/images/workspace.png)

**终端与运行任务** —— 基于 node-pty 与 xterm.js 的交互式终端（Ctrl+J 呼出）。通过启动 Schema 管理项目运行配置，自动识别启动脚本、一键启动；内置项目级终端集合，支持独立会话与多标签；开发服务统一管理，支持多项目并行。

![终端与运行任务](./docs/images/project-runner.png)

**Git 与 AI Commit** —— 未提交文件树、提交历史、分支与 Stash 在同一页面分栏协作；AI Commit 基于项目改动生成标准化提交信息，支持本地 Agent 通道与提示词复制，操作过程按时间轴记录在日志区。

![Git 与 AI Commit](./docs/images/ai-commit.png)

**浏览器集成与截图** —— Ctrl+Shift+S 启动统一管理的浏览器实例；整页长截图与指定元素截图，独立查看器中缩放浏览、复制或保存。

![浏览器截图](./docs/gifs/browser-screenshot.gif) 

**学习中心** —— 本地学习笔记与可复用 Markdown 资料：分类、标签、收件箱与回顾筛选，引用关联双向可查。

![学习中心](./docs/images/learning.png)

### 桌面集成

系统托盘面板 · 全局快捷键（主题切换 / 会话捕获 / 浏览器截图 / Agent 会话总结 / 路由目录 Ctrl+Shift+H）· 开机自启 · 多窗口 · 中英双语 · 深浅色主题 · 项目主题色自定义

> Workbench 自身的日常功能开发、重构与维护，也大量由 Agent 在 Workbench 内完成——以真实使用反馈持续验证和迭代产品。

---

## 快速开始

环境要求：Windows 10+（推荐 Windows 11）、Node.js 22 LTS、npm、Git。

```powershell
git clone https://github.com/yyc-labs/Workbench.git
cd ide-electron
npm install
npm run dev
```

`postinstall` 会为 Electron 重建 `node-pty`；如果安装后终端能力异常，可手动执行 `npm run rebuild:pty`。

> **内置 Agent 开箱即用**，只需在「设置 → 模型配置」里添加一个 Provider。需要运行外部 Agent CLI 时，单独安装你想使用的 Agent（下文以 Claude Code、Codex 为例）并按官方文档完成登录：

```powershell
npm install -g @anthropic-ai/claude-code   # 可选
npm install -g @openai/codex               # 可选
```

## 平台支持

Workbench 目前仅提供 **Windows** 安装包，并原生支持 **WSL** 项目（自动探测发行版，在 WSL 内通过 tmux 管理会话）。macOS 与 Linux 尚未经过充分验证，暂不保证稳定性。

## 架构

Workbench 遵循 Electron 进程边界，将共享契约、平台能力和 UI 编排分离：

```mermaid
graph TB
    subgraph Renderer
        UI[React 页面与组件 · Zustand Store]
    end
    Bridge[Preload Bridge<br>类型安全 contextBridge API]
    subgraph Main [Electron Main Process]
        IPC[IPC Handlers]
        subgraph Core [Core Domains]
            D1[Runtime · Git · Transcript]
            D2[Agent Hooks · AI Commit · Learning]
            D3[Local Agent · Approval · Sessions]
        end
        subgraph Infra [Infrastructure]
            I1[模型中枢 / AI Gateway HTTP 服务]
            I2[Agent Hook Gateway HTTP 服务]
            I3[runner · node-pty<br>WSL Bridge · tmux · Playwright CDP]
        end
    end

    UI --> Bridge --> IPC --> Core
    Core --> Infra
    I2 --> D1
    I1 --> Providers[AI Providers<br>OpenAI / Anthropic / 自定义]
    D3 --> I1
```

- **Renderer**：React 页面与组件、应用状态、主题、编辑器与交互
- **Preload**：隔离的 contextBridge，暴露最小化、类型安全的 API
- **Main · Core Domains**：主进程按业务域拆分为 20+ 独立模块，入口层收敛为装配层；涵盖 Git、Runtime、Transcript、Hooks、Learning、AI Commit、本地 Agent、审批通道、会话聚合
- **Main · Infrastructure**：模型中枢、Hook Gateway、node-pty、WSL Bridge、tmux、Playwright
- **Shared**：跨层类型、配置模型、Runtime Profile 与 IPC 契约

**技术栈**：Electron 42 · React 18 · TypeScript · Zustand · Monaco Editor · xterm.js / node-pty · Playwright · Mermaid · KaTeX · pdfjs-dist · docx-preview · zod

完整分层职责与数据流见 [`docs/reference/architecture.md`](./docs/reference/architecture.md)。

## 开发

```powershell
npm run typecheck      # 类型检查
npm run check:style    # 样式检查
npm test               # 运行测试
npm run verify         # 完整验证
```

构建 Windows 安装包：

```powershell
npm run build          # 构建应用资源
npm run dist:win       # 生成 Windows x64 NSIS 安装包
```

构建产物位于 `release/`，发布流程见 [`docs/release/release-process.md`](./docs/release/release-process.md)。当前安装包尚未配置代码签名证书，安装时可能出现 SmartScreen 提示。

## 路线图

**近期**

- 更多 AI Runtime Provider 与集成
- 内置 Agent 能力持续增强（多模态、工具生态）
- 完善发布自动化与分发渠道

**长期**

- macOS / Linux 平台支持

## 参与贡献

欢迎提交 Issue 和 Pull Request：

1. Fork 仓库并创建功能分支
2. 完成聚焦的代码修改，适当补充测试
3. 运行 `npm run verify` 通过检查
4. 提交 Pull Request 并说明背景和验证结果

修改 Runtime 行为时，请保持 `renderer`、`preload`、`main` 和 `shared` 之间的进程边界，并同时评估 Windows Native 与 WSL 执行路径。

## 安全说明

请勿在 Issue、Pull Request、截图或提交记录中包含 API Key、访问 Token、私人会话记录或其他敏感信息。涉及安全问题时，请在公开披露漏洞细节前先私下联系维护者。

## 许可证

[MIT License](./LICENSE) · Copyright © 2026 YYC Labs

## 作者

**YYC Labs**

- GitHub: [yyc-labs](https://github.com/yyc-labs)
- QQ group: `1095597870`
