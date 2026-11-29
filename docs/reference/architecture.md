# Workbench 模块与架构说明

Workbench 是一个以本地项目为中心的 Windows 桌面开发工作台。它把代码、Git、终端、AI Runtime、AI 会话、Markdown 文档和学习资料组织在同一个项目上下文中。

## 产品模块

### 项目工作区

项目工作区负责添加、切换和管理本地项目，并保存最近打开记录。项目是 Workbench 中其他能力的上下文边界：代码、Git、终端、Runtime 和 Transcript 都可以关联到当前项目。

### 代码工作区

代码工作区提供项目文件树、文件读取、编辑、保存、差异查看和 Markdown 预览。编辑器基于 Monaco Editor，适合浏览源代码、进行局部修改以及查看 AI 修改后的结果。

### Git 工作流

Git 模块负责读取仓库状态、分支、提交记录、文件差异和冲突信息，并提供暂存及常用操作。Git 能力属于主进程领域服务，Renderer 只消费经过 IPC 契约约束的数据和操作结果。

### 终端与进程运行

终端模块基于 `node-pty` 和 `xterm.js`，为项目提供交互式 Shell 和运行任务能力。主进程负责创建、写入、调整大小、退出和清理伪终端，Renderer 负责终端显示和用户交互。

项目运行时需要明确区分 Windows Native 和 WSL：Windows 项目使用 Windows 路径和进程环境，WSL 项目使用对应发行版中的路径和执行环境。

### AI Runtime

AI Runtime 是 Workbench 的本地 AI CLI 编排模块。它按项目保存 Runtime Profile，负责选择 Provider、执行目标、启动方式和相关参数，并支持 Claude Code、OpenAI Codex CLI 等本地工作流。

### AI Gateway

AI Gateway 为 Provider、模型和 Codex 兼容接口提供统一配置入口。它支持模型路由、Gateway 绑定、流式响应以及重试和协议兼容处理。Runtime 负责运行本地 AI CLI，Gateway 负责统一模型和协议接入。

### Agent Hooks 与 Transcript

Agent Hooks 提供本地 AI 工具事件接入能力。Claude Code 和 Codex CLI 的 Hook 事件经过本地 Gateway 归一化后，通过 Electron 事件转发到 Renderer，用于展示 Agent 生命周期和执行日志。

Transcript 模块负责导入、解析、持久化和浏览 AI 会话记录。外部脚本也可以通过 [Transcript Import API](./hooks/transcript-import-api.md) 将 Markdown、日志、诊断结果或代码审查结果归档到指定项目。

### 会话历史的行归类

会话页读取各家 CLI 落盘的 JSONL，按白名单归类消息，判定集中在 `providers/shared/row-shapes.ts`（全量解析、增量续读、分页/全文检索三条路径共用同一套规则）：

- **真正丢弃**：claude 形状（claude / qodercli / qodercli-cn）里 `isSidechain` 的子链噪声，以及各家白名单之外的行类型（`file-history-snapshot`、`event_msg`、`function_call` 等）。
- **归系统卡（不丢弃）**：`isCompactSummary` 的上下文压缩摘要——由模型生成却记在 `type='user'` 行上；整段以 `<system-reminder>` / `<task-notification>` / `<environment_context>` / `<user_instructions>` 开头的注入行（环境说明、时间、任务回执、错误重试）；codex 的 `developer` 角色行。这些内容仍进消息列表与检索，只是渲染成折叠的系统卡，不再冒充用户诉求，也不会被选作会话标题或「原始诉求」。
- **例外**：注入标签里夹着 `<user_query>` 的整行仍是用户消息，标题只取 `<user_query>` 段。

归类规则改动必须同步递增对应 provider 的 `parserVersion`，否则旧缓存不会重解析。

### 需求池与 Agent 派发

需求池把「怕忘的事」记成项目内的 Markdown 文件（`.yworkbench/requirements/`，目录自带 `.gitignore`，默认不进版本库），按 `待办 → 已排期 → 已派发 → 待验收 → 完成` 流转，并可一条一条派发给 AI Agent：主进程复用 agent-history handoff 的 Runtime 注入链，把指向需求文件的 prompt 作为 agent 的首轮输入；WSL 等无法自动拉起的目标降级为「复制 prompt 手动粘贴」。详见 [需求池](./requirement-pool.md)。

### Markdown 工作区

Markdown 工作区支持 GFM、代码高亮、表格和 Mermaid 图表渲染，并逐步加强与项目文件及系统文件的关联。它既可以作为代码工作区中的预览能力，也可以作为独立的文档沉淀空间。

### 学习中心与浏览器截图

学习中心用于维护结构化笔记、分类、技能和浏览器辅助学习资料。浏览器截图模块支持网页长截图、固定元素处理、元素标记和独立预览，为学习中心和项目文档提供视觉素材来源。

### 快捷操作

快捷操作（Quick Actions）把「打开项目、启动运行任务、打开目录、打开网址」预定义为可复用操作，在 Home 区块、设置面板和桌面 `.lnk` 图标中触发。操作定义持久化在应用配置中，主进程 quick-actions 域统一负责 CRUD、执行分发与桌面快捷方式生命周期；`run-task` 类型的环境判定完全复用 RunTaskService，本域不引入新的 Windows/WSL 分支。

快捷操作支持定时启动（一次性 / 每天 / 每周）。主进程调度器以分钟级 tick 评估，`lastRunDate` 幂等哨兵保证同一天只触发一次；启动或休眠恢复后 5 分钟宽限窗口内补跑，超过则当天跳过；执行失败按线性退避重试（同日最多 3 次），定时执行走 silent 语义不抢占窗口焦点。

### 节假日日历

节假日日历（CalendarService）是主进程基础服务，统一回答「某一天是法定节假日、调休补班日、周末还是工作日」。数据只存储特殊日期，普通工作日和周末按星期推算；内置年度 JSON 兜底，用户目录缓存可覆盖，年度数据缺失时降级为纯星期判断，无网络照常可用。

查询与更新分离：CalendarService 只做同步内存查询，不知道网络的存在；CalendarUpdater 负责低频联网同步（持久化限频、一次性本地定时器、上游格式映射与校验、内容哈希比较、原子替换），更新失败不影响日期查询和定时任务执行。「仅工作日执行」的定时语义经 CalendarService 判定：法定节假日与普通周末跳过，调休补班日照常执行。

## Electron 分层

```mermaid
graph TD
    User[开发者] --> Renderer[Renderer UI<br/>React + Zustand]
    Renderer --> Preload[Preload API<br/>contextBridge]
    Preload --> IPC[IPC handlers]
    IPC --> Main[Electron main domains]
    Main --> Project[项目文件]
    Main --> Git[Git]
    Main --> Runtime[Runtime 与进程执行]
    Main --> Gateway[AI Gateway]
    Main --> Transcript[Transcript 与学习服务]
    Main --> Windows[Windows 与 WSL]
    Shared[Shared contracts] -.-> Renderer
    Shared -.-> Preload
    Shared -.-> Main
```

### Renderer

Renderer 负责页面路由、复用组件、主题、编辑器、终端显示、应用状态和用户交互。页面按产品领域拆分，跨页面状态以 Zustand Store 为统一来源。

### Preload

Preload 通过 `contextBridge` 暴露最小化、类型安全的 API。它负责组装调用接口和事件订阅，不承载主进程业务逻辑。

### Main process

Main process 承担文件系统、进程、Git、窗口、Runtime、AI Gateway、Transcript、Hook、Quick Actions、Calendar 和 Windows 集成等系统能力。具体能力按 domain 组织，IPC 注册层只负责装配 Handler。

### Shared

Shared 保存跨 Main、Preload 和 Renderer 使用的类型、配置模型、Runtime Profile、IPC 契约和纯规则，避免共享层反向依赖具体运行环境。

## 典型 AI 工作流

```text
选择项目
  -> 配置 Windows Native / WSL Runtime
  -> 启动本地 AI CLI 或 Gateway
  -> 在代码、终端和 Git 中执行开发任务
  -> 通过 Hook 捕获 Agent 生命周期
  -> 导入或查看 Transcript
  -> 将解决方案沉淀到 Markdown 与学习中心
```

## 设计边界

- Renderer 不直接依赖 Electron Main 实现。
- Shared 不依赖 Main、Preload 或 Renderer。
- 系统能力通过 `shared types -> main domain -> IPC -> preload -> renderer` 传递。
- Runtime 行为显式评估 `useWsl` 和项目执行目标。
- AI 凭据和 Provider Secret 通过本地配置管理，不提交到仓库。

## 相关文档

- [Agent Hook Gateway](./hooks/agent-hook-gateway.md)
- [Transcript Import API](./hooks/transcript-import-api.md)
- [发布流程](../release/release-process.md)
