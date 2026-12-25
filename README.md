# Workbench

> 为 AI 编程打造的本地开发工作台


![Platform](https://img.shields.io/badge/platform-Windows-0078D4) ![Electron](https://img.shields.io/badge/Electron-42-47848F) ![Mobile](https://img.shields.io/badge/mobile-Android%20%2F%20iOS-3DDC84) ![License](https://img.shields.io/badge/license-MIT-green) [![npm](https://img.shields.io/npm/v/yworkbench?label=npm)](https://www.npmjs.com/package/yworkbench)

![Workbench 主界面](./docs/images/workbench-home.png)

**Workbench 既承载所有 AI Agent，也内置了自己的 Agent —— 它为 AI 编程提供一个运行的地方。**

它是一个围绕本地项目组织的桌面工作台：内置本地 Agent、AI Runtime、终端、Git、需求、会话记录与文档在同一界面中协作，让 AI 辅助开发拥有一个统一的工作上下文。配对后的手机（Workbench Remote）通过局域网接入同一台电脑：查看会话与项目文件、推进 Agent、响应审批——执行始终发生在电脑上。

[架构文档](./docs/reference/architecture.md) · [手机端能力边界](./docs/reference/remote-mobile-boundary.md) · [1.0.118 更新日志](./docs/development/release-notes-1.0.118.md) · [Releases](https://github.com/yyc-labs/Workbench/releases) · [反馈 Issue](https://github.com/yyc-labs/Workbench/issues)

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

同一份工作上下文还能延伸到手机：电脑端开启局域网远程访问后，手机扫码配对即可查看会话与项目文件、推进 Agent、响应审批——执行始终发生在电脑上，手机只是远端操作端。

## 它和 AI Code Editor 有什么不同？

Workbench 不是另一个 Cursor，也不是又一个 AI Agent 封装：

| | AI Agent<br>(CLI / 桌面应用) | AI Code Editor<br>(Cursor 等) | Workbench |
| --- | --- | --- | --- |
| 形态 | 独立运行的 Agent | 内嵌 AI 的编辑器 | 承载 Agent 的桌面工作台 |
| Agent 在哪运行 | 各自的终端或窗口 | 编辑器内置 | 内置本地 Agent + 集成终端里的外部 Agent |
| 多个 Agent 共存 | 各自独立 | 通常单一内置 | 同一界面管理多种 AI Agent，会话统一回看 |
| 会话沉淀 | 散落的本地文件 | 工具内会话 | Transcript 项目历史 + 会话页聚合 |
| 手机协同 | 需自建远程方案 | 多数没有 | 局域网扫码配对，手机可看会话、推进 Agent、响应审批 |
| 角色 | 引擎 | 引擎 + 编辑器 | **引擎的运行环境，自带一个引擎** |

> Workbench 不替代你的 AI Agent —— 它为它们提供一个运行的地方，也随时可以自己上手。

---

## 核心能力

### AI 基础设施

**内置本地 Agent** —— 不依赖任何外部 CLI 的 ReAct Agent：按项目发起对话，工具调用（读写文件、终端命令、搜索、图片输入、内置浏览器）以运行组形式在工作过程里折叠展示；写操作有校验、三档审批与撤销，长会话自动压缩上下文；支持多 run 并行、子 Agent 委派与轨迹回看、发送队列、会话归档、运行统计与按模型计价、检查点恢复，以及项目级命令规则。

![内置本地 Agent](./docs/images/agents.png)

**AI Runtime** —— 按项目配置并一键启动外部 AI Agent CLI（Claude Code、Codex、codebuddy），支持并行运行多个 AI Coding 会话。Runtime Profile 显式区分 Windows Native 与 WSL 执行路径：Windows Native 直接打开独立的 Windows Terminal 窗口，WSL 项目由 tmux 托管、可重新 attach；主界面负责启动、停止、进程状态与运行诊断。

![AI Runtime](./docs/images/ai-runtime.png)

**ACP 外部 Agent（实验性）** —— 通过统一的 Agent Runtime 连接 Qoder CN、CodeBuddy 等支持 Agent Client Protocol 的外部 Agent，也支持导入任意兼容 CLI（与 Zed `agent_servers` 同形），与内置本地 Agent 共用同一套会话与线程模型。在「设置 → Agent 与模型 → ACP Agent 登录」中按项目登录、管理自定义代理与并发数，关闭总开关即可释放全部 ACP 进程并保留会话历史。ACP 目前为实验性功能，插话、取消、审批、子会话与 Elicitation 等能力按各 Agent 的协议协商结果降级；配套 ACP 连接日志落盘与 HTML 日志查看器便于排查。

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

昨天让 Agent 干了什么、改了哪些地方、为什么这么改——按项目回溯，会话内容与代码双向跳转（正文里的 `path:line` 引用可点击定位），并可生成分享快照。引用会保留当时的文件快照，可回看历史版本并与当前文件对比。

也可以随时按下 **Ctrl + Shift + L**：Workbench 会向当前聚焦的 Agent 终端粘贴一条提示词，Agent 自动获取 skill、总结本次会话并导入转录库——无需手动整理，每个 Agent 都能自己完成会话沉淀。

![Transcript 会话记录](./docs/images/transcript.png)

任务完成或需要确认时，桌面通知与飞书会实时收到提醒，点击通知可直接跳到对应会话。

![AI 消息通知](./docs/images/ai-notifications.png)

### 多端协同

**LAN 远程访问** —— 电脑端内置局域网网关（设置 → 远程访问）：只列出私有 IPv4 网卡供选择，默认端口 43128，不暴露公网。启动时生成长效主机密钥与自签名证书（系统安全存储不可用时降级为临时身份），配对二维码携带一次性 nonce 与服务器指纹（120 秒过期）；手机扫码后需在电脑上核对验证码并勾选授权范围（读权限默认授予，项目文件读取需单独勾选；写权限必须显式勾选），之后可随时吊销设备、轮换主机密钥，并查看网关活动审计日志。

**手机端 Workbench Remote** —— Capacitor 移动端工程，手机与电脑处于同一 Wi-Fi 即可配对使用：

| | | |
| --- | --- | --- |
| ![会话列表](./docs/images/mobile-sessions.png) | ![对话页](./docs/images/mobile-chat.png) | ![项目页](./docs/images/mobile-projects.png) |
| 会话列表：按项目聚合，带花费与时间 | 对话：工作过程、工具卡、排队 / 插话、模型切换 | 项目与最近查看的文件 |
| ![项目弹窗](./docs/images/mobile-project-sheet.png) | ![文件浏览](./docs/images/mobile-files.png) | ![我的](./docs/images/mobile-me.png) |
| 项目弹窗：新建会话、浏览文件、项目状态 | 文件浏览：目录树与只读预览 | 我的：连接状态、这台电脑、本机权限 |

| 手机上能做什么 | 说明 |
| --- | --- |
| 看 | 项目列表与项目洞察、会话列表、消息正文与子 Agent 轨迹、执行计划与步骤进度、运行任务状态与日志尾部、Git 分支与变更文件（只读） |
| 推进 | 新建会话、发送消息、插话、排队项“立即发送”、停止运行、管理发送队列、切换模型、重命名会话、归档 |
| 审批 | 查看并响应 Agent 的审批请求；高危操作仍需在电脑端确认 |
| 文件 | 浏览项目文件并预览 Markdown / 代码 / CSV / 图片 / PDF（需单独授予项目文件读取），文件访问永久只读 |
| 体验 | 下拉刷新、系统通知（审批请求与运行终态）、最近查看的文件、本地缓存管理 |

> 手机是完整的远端操作端，但不是数据权威：会话、运行与项目文件的唯一事实来源是电脑磁盘，手机本地 SQLite 只是可丢弃的缓存。凡是会删除、覆盖或回滚电脑上权威数据的能力（检查点恢复、撤销改动、写入项目文件、终端输入、Git 写操作、删除会话）一律不提供。裁决表见 [移动端远程能力边界](./docs/reference/remote-mobile-boundary.md)。

**跨端共享包** —— `packages/remote-protocol`（配对、鉴权、作用域、DTO 与事件的唯一协议源）与 `packages/agent-ui`（会话、推理、工具卡片等对话呈现）由桌面端与手机端共用同一份实现；`packages/file-preview` 提供手机端的 Markdown / 代码 / CSV / 图片 / PDF 预览与样式。

### 开发工作区

**需求页** —— 项目的需求以 Markdown 卡片管理：状态、优先级、排期一屏切换；正文里可直接引用项目文件与图片附件；「生成通道」可选模型直连、本机 Agent 或手动输入（按文本规则预填，不调用 AI），把需求整理成结构化提示词后一键派发到 Agent 会话执行。

![需求页](./docs/images/requirements.png)

**共享链接库** —— 跨项目共享的文档链接组（网址或 SSH），凭据用系统安全存储加密；项目可以订阅链接组，在项目文档卡片里直接打开链接、复制账号密码。

**集成开发工作区** —— 文件树、Monaco 编辑器（TextMate 语法）、Markdown 预览（GFM / Mermaid / KaTeX / 滚动同步 / 分栏），图片、视频、CSV、HTML、PDF、Word 直接预览。代码工作区侧栏支持拖拽排序与面板管理，可维护工作集、把项目终端接入侧栏、直接编辑并保存文件（未保存变更有提示），另有结构化预览灯箱；Ctrl/Cmd+滚轮调字号、浏览器按站点缩放时统一显示顶部提示胶囊。

![集成开发工作区](./docs/images/workspace.png)

**终端与运行任务** —— 基于 node-pty 与 xterm.js 的交互式终端（Ctrl+J 呼出），支持终端主题选择与偏好持久化、终端能力自动协商与视口自适应。通过运行任务配置（`.yworkbench/run-tasks.json`）管理项目运行配置，自动识别启动脚本、一键启动；内置项目级终端集合，支持独立会话、多标签与停靠拖拽排序；开发服务统一管理，支持多项目并行。

![终端与运行任务](./docs/images/project-runner.png)

**Git 与 AI Commit** —— 未提交文件树、提交历史、分支与 Stash 在同一页面分栏协作；AI Commit 基于项目改动生成标准化提交信息，支持本地 Agent 通道与提示词复制，操作过程按时间轴记录在日志区。

![Git 与 AI Commit](./docs/images/ai-commit.png)

**内置浏览器面板与浏览器 Agent** —— 代码页内嵌浏览器（WebContentsView，Ctrl+B 开关），可停靠在第三列或悬浮移动，F11 全屏、Shift+F11 只留页面；新标签页卡片显示站点图标，支持自定义 User-Agent、按站点记忆缩放、视图模式与 guest 策略控制、下载管理与下载托盘；标签可拖拽，页面上可直接做选区标注并写下笔记，标注会随快照进入 Agent 上下文。顶层浏览器卡片窗口支持快捷键与手势中继（快捷键可在设置中配置）。Agent 通过一组浏览器工具操作同一个浏览器：页面索引快照、批量步骤、等待条件（元素 / 文本 / 活动 / 事件）、脚本求值（按风险分级）、CSS 注入与截图；操作用户自己打开的标签需要单独审批。Ctrl+Shift+S 仍可随时截取整页或指定元素。

![浏览器截图](./docs/gifs/browser-screenshot.gif) 

**学习中心** —— 本地学习笔记与可复用 Markdown 资料：分类、标签、收件箱与回顾筛选，引用关联双向可查；可以维护自建 Skill 库，学习笔记也能交给受管 Edge 中的网页 AI 站点处理并回收结果。

![学习中心](./docs/images/learning.png)

**快捷操作** —— 把「打开项目、启动或重启运行任务、打开目录、打开网址」固化成可一键执行的动作：首页标题栏可随时触发，支持分组与排序，可按日 / 周定时（可只在工作日执行，计划时间后 5 分钟宽限内补跑），也能生成 Windows 桌面快捷方式。

### 桌面集成

系统托盘面板 · 全局快捷键（首页 Ctrl+Alt+H（默认唤起窗口并复位默认标签，可在设置里改为仅恢复窗口）/ 主题切换 Ctrl+Alt+L / 会话捕获 Ctrl+Shift+K / 浏览器截图 Ctrl+Shift+S / Agent 会话总结 Ctrl+Shift+L / 顶层浏览器卡片 Ctrl+Alt+Win+Space（Ctrl+Alt+Win+P 在置顶与普通窗口间切换，卡片窗口快捷键可在设置里配置））· 应用内快捷键（终端面板 Ctrl+J / 浏览器面板 Ctrl+B / 路由目录 Ctrl+Shift+H）· 开机自启 · 多窗口 · 中英双语 · 深浅色主题 · 项目主题色自定义

设置里还有两个排障入口：**进程与端口**只读列出监听 TCP 端口的进程、PID 与命令行；**Agent 日志工作台**汇总 AI Gateway 请求与 Hook 事件，可按来源、级别、路由过滤，查看结构化 JSON 与流程视图，并导出 Markdown。

> Workbench 自身的日常功能开发、重构与维护，也大量由 Agent 在 Workbench 内完成——以真实使用反馈持续验证和迭代产品。

### Agent 运行时：yworkbench CLI 与 YScene

**yworkbench CLI** —— 随 Workbench 分发、也可独立安装（[npm: yworkbench](https://www.npmjs.com/package/yworkbench)，`npm install -g yworkbench`，需 Node.js ≥ 22.5）的 Agent 运行时命令行：给 Claude Code、Codex 等编码 Agent 安装与检查 Skill、校验 `.yscene` 场景、导入会话转录、环境体检（`yworkbench doctor`）；通过 `--env` 在 Windows 与指定 WSL 发行版之间切换文件系统环境。

**YScene** —— 文件化的可视化场景协议：Agent 只写普通文件（一个 JSON 清单 + 若干 SVG 模块），Workbench 负责合成可缩放、可交互的场景，支持分组、自动布局、跨场景连线与 text / mermaid 模块；清单损坏时降级为原文加诊断，而不是整页报错。

---

## 快速开始

环境要求：Windows 10+（推荐 Windows 11）、Node.js 22 LTS、npm、Git。

```powershell
git clone https://github.com/yyc-labs/Workbench.git
cd Workbench
npm install
npm run dev
```

`postinstall` 会为 Electron 重建 `node-pty`；如果安装后终端能力异常，可手动执行 `npm run rebuild:pty`。

> **内置 Agent 开箱即用**，只需在「设置 → 模型配置」里添加一个 Provider。需要运行外部 Agent CLI 时，单独安装你想使用的 Agent（下文以 Claude Code、Codex 为例）并按官方文档完成登录：

```powershell
npm install -g @anthropic-ai/claude-code   # 可选
npm install -g @openai/codex               # 可选
```

手机端（可选）：

```powershell
cd mobile
npm install
npm run dev        # 在浏览器里预览移动端界面
npm run build      # 类型检查 + 构建 web 资源
npm run cap:sync   # 同步到 Android / iOS 原生工程
npm run android:build    # 构建 Android Debug APK（每次自动递增版本号）
npm run android:install  # 构建并安装到当前连接的手机
```

打包 Android 需要本机已安装 Android Studio 与 SDK。手机与电脑需在同一 Wi-Fi，在「设置 → 远程访问」里启动网关，再用手机 App 扫码配对。

## 平台支持

Workbench 桌面端目前仅提供 **Windows** 安装包，并原生支持 **WSL** 项目（自动探测发行版，在 WSL 内通过 tmux 管理会话）。macOS 与 Linux 尚未经过充分验证，暂不保证稳定性。

**手机端 Workbench Remote** 是 Capacitor 工程：Android 已接入并随仓库提供构建配置，iOS 工程同样在仓库内，但尚未做签名与发布验证。手机与电脑必须处于同一局域网，不支持公网暴露。

## 架构

Workbench 遵循 Electron 进程边界，将共享契约、平台能力和 UI 编排分离：

```mermaid
graph TB
    subgraph Desktop [桌面端 Electron]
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
                D4[Remote Gateway · Browser Panel]
                D5[Agent Runtime · ACP 实验性]
            end
            subgraph Infra [Infrastructure]
                I1[模型中枢 / AI Gateway HTTP 服务]
                I2[Agent Hook Gateway HTTP 服务]
                I3[runner · node-pty<br>WSL Bridge · tmux]
                I4[浏览器运行时 WebContentsView<br>CDP · 快照 · 等待 · 标注]
                I5[LAN 远程网关服务<br>配对 · 鉴权 · 作用域 · 审计]
                I6[ACP 连接 · Browser MCP<br>Host Services]
            end
        end
    end

    subgraph Mobile [手机端 Workbench Remote]
        M1[Capacitor · React 页面<br>SQLite 缓存 · 本地通知]
    end

    subgraph Packages [共享包 packages]
        P1[remote-protocol · agent-ui · file-preview]
    end

    UI --> Bridge --> IPC --> Core
    Core --> Infra
    D5 --> I6
    M1 -->|局域网 · 扫码配对| I5
    I5 --> Core
    UI -.共用.-> P1
    M1 -.共用.-> P1
    I2 --> D1
    I1 --> Providers[AI Providers<br>OpenAI / Anthropic / 自定义]
    D3 --> I1
```

- **Renderer**：React 页面与组件、应用状态、主题、编辑器与交互
- **Preload**：隔离的 contextBridge，暴露最小化、类型安全的 API
- **Main · Core Domains**：主进程按业务域拆分，入口层收敛为装配层；涵盖 Git、Runtime、Transcript、Hooks、Learning、AI Commit、本地 Agent、审批通道、会话聚合、Agent Runtime（ACP 实验性）、远程网关、浏览器面板与浏览器 Agent
- **Main · Infrastructure**：模型中枢、Hook Gateway、node-pty、WSL Bridge、tmux、浏览器运行时（WebContentsView + CDP）、LAN 远程网关、ACP 连接与 Browser MCP / Host Services
- **Shared / packages**：跨层类型、配置模型、Runtime Profile 与 IPC 契约；`packages/` 下是桌面与手机共用的协议、对话呈现与文件预览
- **手机端**：Capacitor + React，经局域网网关接入电脑，本地 SQLite 只做缓存

**技术栈**：Electron 42 · React 18 · TypeScript · Zustand · Monaco Editor · xterm.js / node-pty · Playwright (CDP) · Mermaid · KaTeX · pdfjs-dist · docx-preview · zod · Capacitor（Android / iOS）· Vite · SQLite

完整分层职责与数据流见 [`docs/reference/architecture.md`](./docs/reference/architecture.md)。

## 开发

```powershell
npm run typecheck      # 类型检查
npm run check:style    # 样式检查
npm test               # 运行测试
npm run verify         # 完整验证
```

手机端有独立的类型检查：`cd mobile && npm run typecheck`。

构建 Windows 安装包：

```powershell
npm run build          # 构建应用资源
npm run dist:win       # 生成 Windows x64 NSIS 安装包
```

构建产物位于 `release/`，发布流程见 [`docs/release/release-process.md`](./docs/release/release-process.md)。当前安装包尚未配置代码签名证书，安装时可能出现 SmartScreen 提示。

## 路线图

**近期**

- 手机端与桌面端能力持续对齐（按 [移动端远程能力边界](./docs/reference/remote-mobile-boundary.md) 的裁决表推进）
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
