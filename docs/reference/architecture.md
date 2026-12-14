# Workbench 模块与架构说明

Workbench 是一个以本地项目为中心的 Windows 桌面开发工作台。它把代码、Git、终端、AI Runtime、AI 会话、Markdown 文档和学习资料组织在同一个项目上下文中。

## 产品模块

### 项目工作区

项目工作区负责添加、切换和管理本地项目，并保存最近打开记录。项目是 Workbench 中其他能力的上下文边界：代码、Git、终端、Runtime 和 Transcript 都可以关联到当前项目。

### 代码工作区

代码工作区提供项目文件树、文件读取、编辑、保存、差异查看和 Markdown 预览。编辑器基于 Monaco Editor，适合浏览源代码、进行局部修改以及查看 AI 修改后的结果。

代码高亮统一走 TextMate：语法来自 `tm-grammars` 依赖，由 `script/gen-textmate-manifest.mjs` 生成 `lib/textmate/tm-grammars.manifest.ts` 清单，按 scope 懒加载（打开某种语言才拉对应语法分片）。代码页编辑器、只读预览（`MonacoTextViewer`）和 Git 差异编辑器共用同一套分词与主题色表；`.tsx` / `.jsx` 使用独立语言 id（`typescriptreact` / `javascriptreact`）挂 JSX 语法，并复用 Monaco TS 语言服务。项目文件到语言 id 的映射收敛在 `src/core/shared/codeLanguage.ts`，主进程与 Renderer 共用。没有语言服务时普通标识符会落在默认前景色上，`lib/textmate/textmate.identifierRecolor.ts` 会把这些"语法没覆盖的标识符"补成主题变量色（近似 VS Code 语义高亮）；Markdown、HTML 系、配置、CSS、Shell 等正文/配置类语言不参与补色。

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

### 内置 Agent 的会话数据

内置 Agent 的会话记录（`threads/<projectId>/<threadId>/` 下的消息、上下文快照、审计日志、备份与附件）落在**用户 home**：`<home>/.yworkbench/local-agent/`。放在 home 而不是 userData，是为了让会话记录不随应用安装位置、版本升级或重装而迁移。解析只有一个决定点（`local-agent/data-root.ts` 的 `resolveLocalAgentDataRoot`），主进程与 worker 共用同一份取值。

旧位置 `<userData>/local-agent` 保留为搬迁来源，**只读不写**。搬到 home 是设置页「会话数据位置」里的手动动作（`localAgentService.relocateStorage()` → `data-relocation.ts`）：只复制、不删除旧目录（留作回滚托底），重复执行只补齐缺失文件，全部成功才写 `relocation.json` 标记。

旧目录可以清除，但**必须先备份**：设置页「备份并清除旧目录」（`data-cleanup.ts`）把整份数据复制到 `<home>/.yworkbench/local-agent-backups/<时间戳>/`，**校验备份文件数与来源一致后才删除**；备份或校验任何一步失败都保留旧目录。最近一次备份位置写入 dataRoot 的 `cleanup.json`，设置页始终显示可回退的路径。

文件工具对该目录**能读、不能写**（`file-access.ts` 的 `localAgentStorageDir` 判定），避免一次误写改坏回放与撤销所依赖的历史；它现在是新位置的路径，不再指向 userData。

会话目录的**体积**同样是设计的一部分（长会话里上下文快照与逐次备份会无界增长）：

- 上下文快照按 gzip 落盘（`contexts/<runId>.json.gz`）；每会话保留份数由设置项 `maxContextsPerThread` 控制（默认 12，`-1` = 不限），主进程与 worker 各自拿到配置后 `repository.setContextRetention()` 一次。读路径对旧版未压缩的 `.json` 继续兼容。
- 快照在**首个请求发出前先预写一份**（react loop 里按轮只写一次），run 收尾（finally）时再覆盖成最终版：运行中打开「查看上下文」看到的就是本轮首个请求的输入，弹窗注明「结束后更新为最终版」，会话首轮也不会空白。预写仍可能不存在（排队中、worker 还没启动、首个请求前就失败），这时 `localAgentService.getRunContext` 退回同会话最近一份快照，并在返回值里用 `sourceRunId` 标出来源，弹窗据此打「上一次快照」标识（→ `AgentContextDialog`）。状态变化后弹窗会重新取一次，换成有本轮快照的那份。
- 写前备份改为内容寻址：`backups/<runId>-<seq>.json` 只存指针（path + sha256），正文按 sha256 只存一份 `backups/blobs/<sha256>.gz`；同一文件反复修改或改回同样内容都不再重复占盘。
- `runs/messages/events/changes` 四条追加日志在写入时跳过与上次内容完全相同的行（summary/消息指纹），不再重复落盘。
- 设置页「磁盘占用」按分类（上下文/备份/日志/附件/子代理/其它）显示体积，并提供两个手动动作：**压实存储**（`repository.compactThreadStorage()`：旧版未压缩 context 就地转 gzip、上下文按份数回收、追加日志按「同键取最后一条」去重重写；重写前再 `stat` 一次，期间被追加过就放弃，写入侧靠 `.compact.lock` 让路）与**打开目录**。旧位置清除留下的 `<home>/.yworkbench/local-agent-backups/` 只做占用展示 + 跳转，删不删由用户决定。

### Agent 运行时（统一会话模型）

本机 Agent 的 `runs/threads` 仍是本地 Agent 的权威存储，但展示与远程不再直接消费它：`main/agent-runtime/` 把本机 Agent、ACP Agent（Qoder CN / CodeBuddy）与 CLI transcript 包装成同一套 Connection → Session → Thread 契约，统一由 `AgentRuntimeService` 门面暴露给 IPC、远程网关与手机。会话列表按 `native / acp / transcript` 三源合并，事件先落 `userData/agent-runtime/sessions/<hash>/events.jsonl` 再发布，快照由 shared 的幂等归约（`shared/agentRuntime/threadProjection.ts`）重建；能力快照决定 UI 与手机是否渲染插话、取消、模式/配置等入口。ACP 协议、Host Services、子会话与断线续传的完整约束见 [多 Agent 运行时架构](./agent-runtime-architecture.md)。

### 内置 Agent 的记忆

记忆是一份属于 Agent 的资料，不是检索库：**正文留在 Markdown 文件里，进系统提示词的只有标题索引**。项目记忆在 `<项目>/.yworkbench/memory/MEMORY.md`（目录自带 `.gitignore`，默认不进版本库），用户记忆在 `<home>/.yworkbench/agent-memory/MEMORY.md`（跨项目、跨 Windows/WSL 共用一份）。

- 写入优先走 `memory_save` 工具（`local-agent/tools/memory-tools.ts`）：一次调用完成「同标题就地改、否则追加」，落盘前先写临时文件再 rename，并经 `prepareWrite` 进入改动列表（可撤销）。自行编辑文件当然仍然可行，工具只是把读—改—写这三步收成一步。
- `memory_save` 落盘前过三道闸（规则与单测共用 `validateMemoryEntry`）：标题是一句话单行（换行会被当成两条记忆，直接拒绝）、正文不许代码块、命中密钥特征直接拒写且不回显原文。
- **项目记忆直接写，用户记忆先问人**：`scope=user` 会经公共 `askUser` 通道弹确认卡（带将要写入的标题与正文），未批准就不落盘——一条错的全局偏好会静默影响所有项目，所以不给工具自行决定的余地。该路径是本应用自有的固定位置，不再叠加第二层路径审批。
- 索引由 `system-prompt.ts` 在会话创建时读一次并冻结（与 AGENTS.md 同一机制），`local-agent/memory.ts` 用主进程 `fs` 直读，读取失败静默降级为空索引，不阻塞会话。
- **记忆不追更新块，AGENTS.md 追**：`prompt-dispatch.ts` 的 `baselineHash` / `updateBlock` / marker 去重只服务 AGENTS.md，记忆没有对应字段——会话内记忆被改（含 `memory_save`）不会主动告知模型，而是靠索引那句「文件是权威、动手前先读文件」+ 模型自己 `read_file`。取舍：AGENTS.md 是硬规则，过期就会按旧规则写代码；记忆只是目录，逐条 diff 追更新会在长会话里堆出一串与 system 里那份索引并存的快照，噪声大于收益。
- 文件结构与解析规则在 `shared/localAgent/memory.ts`：只有行首 `## ` 是结构，一节一条，标题即那条记忆，正文写理由/证据；**文件顺序就是优先级**（前 20 条进索引，每条截断到 120 字符），没有打分、没有命中统计。
- 优先级：AGENTS.md 规则 > 项目记忆 > 用户记忆；提示词里写死，不靠代码仲裁。

设计取舍与分期见 [23 · 本地 Agent 记忆系统](../todo/23-本地Agent记忆系统-plan.md)。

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

可折叠侧栏的开合手势是全局能力：`components/GlobalSidebarGestureHost` 在 App 壳层统一接管 Ctrl/Cmd + 右键滑动（左右滑开合对应一侧侧栏，下滑开合项目页头部），侧栏通过 `hooks/useSidebarGestureToggle` 登记自己的切换动作即可接入——`components/project-sidebar/useProjectSidebar` 默认自动登记，新增侧栏无需再在页面里挂手势；只有开合逻辑特殊（如窄视口走抽屉态）或只借拖宽能力的抽屉才需要显式处理。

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

- [多 Agent 运行时架构（参考 Zed ACP）](./agent-runtime-architecture.md)
- [移动端远程能力边界](./remote-mobile-boundary.md)
- [Agent Hook Gateway](./hooks/agent-hook-gateway.md)
- [Transcript Import API](./hooks/transcript-import-api.md)
- [发布流程](../release/release-process.md)
