# Workbench 多 Agent 运行时架构（参考 Zed ACP）

> 状态：设计稿 v1.3 · 2026-12-14（完整交付范围，不设 MVP 裁减；v1.3 为架构加固轮：能力双向拆分、统一会话身份、结构化内容块、事件持久化协议、四维状态与队列语义、Host 威胁模型、远程续传与协议协商、ACP Test Agent、统一数据访问契约）
> 参考实现：本地克隆 `references/zed` @ `c83be5b12dd520ce67c7ce22b5e53ebb2ee7ab0b`（`agent-client-protocol = 5.8.0`，启用 `unstable_protocol_v2`）
> 目标：把「本机 Agent」「ACP 外部 Agent」「只读 transcript」统一成 **Connection + Session + Thread** 三层，桌面与手机共用同一份会话模型；Workbench 侧能力完整实现，外部 Agent 未声明的能力由 Adapter 明确降级。

---

## 0. 结论

1. **Connection ≠ Session**：进程连接和对话会话分开。一个连接管理多个会话，会话有自己的 id、消息流和状态。
2. **Session ≠ Thread UI**：协议事件先归一化成 Thread 数据模型，再进 UI；UI 不读 JSON-RPC。
3. **Subagent ≠ Message**：子 Agent 是独立 Session，父子关系只存关联元信息，运行状态存在子会话自己的 Thread 上。
4. **不强迫所有 Agent 走 ACP**：本机 Agent 继续走现有 worker；只读 transcript 作为一种 Adapter 接入，不是另一套会话系统。
5. **能力由 Adapter 声明**：`steer`、`cancel`、`permission`、`subagent`、`load`、`terminal`、`mcp`、`elicitation` 等逐项声明；未知能力一律按保守值处理，UI 与手机端不得假设。
6. **Workbench 能力完整 ≠ 外部 Agent 必须全支持**：本次交付把 Host Services、会话树、能力协商、事件存储、远程链路全部建完；某个 Agent 不支持 `steer`，由统一队列处理；不支持 `session/load`，由本地事件记录恢复；不声明子会话，就明确显示不可用。这是 Adapter 的差异处理，不是功能缩水。
7. **能力双向拆分**：`AgentCapabilitySnapshot`（Agent 能做什么）与 `HostCapabilityAdvertisement`（Workbench 提供什么）分开建模，不塞进同一个对象。
8. **身份统一**：所有 Map、事件、路由、审批、远程订阅、事件存储统一使用 `AgentSessionRef`（`agentId + connectionId + projectId + sessionId`）；裸 `sessionId` 不跨连接成立，也不直接当文件路径。
9. **内容结构化**：消息正文由 Content Block 组成，流式更新定位到块；未知内容保留原始数据，不因兼容旧 UI 而丢弃。
10. **事件可靠性口径**：至少一次接收 + 幂等归约 + 先落盘后发布；不承诺端到端 exactly-once。

### 0.1 交付范围（全部为本次要求）

| 模块 | 本次交付要求 |
| --- | --- |
| Connection | 完整连接生命周期、进程管理、协议协商、认证、断线恢复 |
| Session | 创建、加载、发送、插话、取消、队列、归档；resume / fork / close 按 Agent 能力提供 |
| Thread | 消息、工具、Diff、终端、计划、用量、权限、Elicitation、压缩与提示的结构化展示 |
| Subagent | 独立会话、父子关系、状态跟踪、进入子会话、按能力取消 |
| Host Services | 文件系统、终端、权限、Elicitation、Modes / Config、认证、MCP Server 转发（项目级，进行中） |
| Capabilities | 完整协商、声明、门控与降级 |
| Event Store | 事件持久化、回放、去重、断线恢复 |
| Content Model | 结构化 Block（text / image / tool / diff / terminal / reasoning / structured / unknown），块级流式 op |
| Persistence Protocol | 先落盘后发布、尾行修复、幂等归约、快照压缩、队列持久化、`delivery-unknown` |
| Security Model | 路径越界 / TOCTOU / 终端绕过 / 进程树 / 凭据隔离 / 输出上限 / 入库前脱敏 |
| Test Platform | ACP Test Agent 场景矩阵，覆盖协议、消息、宿主与故障 |
| Data Contract | `AgentSessionRepository` 统一 get / list / subscribe，物理存储各自保留 |
| Adapter | Native、ACP、Transcript 全部接入同一会话模型 |
| Debug | 原始通信日志、脱敏、连接诊断 |
| Remote | 桌面与手机共用 Session 模型、事件和审批 |
| Migration | 现有本机 Agent、CLI Transcript、远程功能完整迁移 |

以上全部纳入本次交付，不设「首版」「暂缓」「以后再做」。具体的分层依赖顺序见 §13，验收矩阵见 §13.9。

### 0.2 交付原则

1. **范围不打折**：不为了降低首轮工作量提前砍掉 Elicitation、Modes、Host Terminal 等能力。MCP Server 转发同样要做，且是完整的项目级实现（不做可行版 / demo）：按 user / project 作用域配置注入 `session/new` / `session/load` 的 `mcpServers`，凭据独立存储。2026-12-14 用户澄清：此前「MCP 不做」属误记，G1 已重新打开（进行中）。
2. **按依赖顺序实施**：内部按 `shared → Connection → Session → Thread → Adapter → Host → IPC/UI → Remote → Migration` 集成，每层完成即接测试；最终一次性交付。
3. **能力差异由 Adapter 声明**：Workbench 自身能力完整，外部 Agent 没有的能力明确降级；不要求所有 Agent 变成同一种 Agent。
4. **测试是交付物**：接口、页面、事件映射、迁移都算未完成，直到有对应的单测、集成测试与实机验收。

---

## 1. 现状审计

### 1.1 已有的四条链路

| 链路 | 位置 | 当前职责 | 问题 |
| --- | --- | --- | --- |
| 本机 Agent | `src/core/electron/main/local-agent/` | worker + supervisor + run/thread 存储；完整消息、工具、审批、子 Agent、撤销 | 只有自有协议；子 Agent 是工具卡里的嵌套轨迹，不是会话树 |
| CLI transcript | `src/core/electron/main/cli-transcript/` | 监听 Claude / CodeBuddy / Codex 落盘 JSONL，descriptor 解析，只读索引；首次查询才扫描建索引，正文按需从源文件分页读取不常驻内存 | 只有「看」，没有连接、没有发送/取消/审批；会话 id 来自文件 |
| 会话历史 | `src/core/electron/main/agent-history/` | 扫描各家 JSONL、搜索、转交、拉起/续聊 | 拉起是终端语义，拿不到实时协议事件 |
| 远程网关 | `src/core/electron/main/remote-gateway/` | `agent.*` 操作本机 Agent；`cli.*` 只读外部会话 | 两套方法、两套 DTO、手机两套页面，能力与交互不一致 |

### 1.2 直接表现

- 手机端 `CliSessionsPage` / `CliSessionPage` 明确写「只读查看」；本机 Agent 在 `SessionsPage` / `ChatPage` 可发送、插话、取消、审批。同一台电脑上的 Agent，用户体验被拆成两种产品。
- 外部 Agent 没有 Connection：会话是文件扫描出来的，无法判断进程是否还活着、是否支持插话、审批应该发给谁。
- `LocalAgentSubagentInfo` 挂在父工具卡上，子 Agent 只有 `transcriptPath`；看不到子会话的独立状态，也不能从会话列表进入。
- 远程协议里 `agent.*` 与 `cli.*` 的列表、历史、订阅实现重复；`packages/agent-ui` 只统一了展示结构，没有统一会话生命周期。
- `ai-connection` 域只是 Provider HTTP 连通性测试，与 Agent 连接无关，不能复用为 Connection Layer。

### 1.3 保留与改造

| 资产 | 结论 |
| --- | --- |
| `local-agent` worker / supervisor / run-repository | **保留**，作为 `native` Adapter 的底层；不改存储与 ReAct 循环 |
| `cli-transcript` parser / store / watcher | **保留**，降级为 `transcript` Adapter 的只读实现 |
| `agent-history` | 保留为历史检索与「在终端里续聊」的入口，不再承担会话实时模型 |
| `approval-service` | **复用**为统一审批通道，新增 ACP 权限请求来源 |
| `packages/agent-ui` | **扩展**为统一 Thread 展示层，桌面与手机共用 |
| `remote-gateway` 的 `agent.*` / `cli.*` | **合并**为统一的 session 方法（协议版本升级） |

---

## 2. Zed 的可迁移结论

### 2.1 分层

```text
Agent Panel / Threads Sidebar        ← 统一聊天界面、Agent Tree、工具卡、审批
        ↑
ACP Thread Layer                     ← Message / Tool / Subagent / Permission 模型
        ↑
ACP Connection Layer                 ← 进程管理、JSON-RPC、协议协商、Session 路由、通信日志
        ↑
Agent Connection Store               ← 多 Thread 复用连接、连接配置
        ↑
Claude / Codex / OpenCode / ...
```

对应源码（相对 `references/zed/`）：

| 关注点 | 文件 |
| --- | --- |
| ACP 连接与 v1/v2 协商 | `crates/agent_servers/src/acp.rs`、`crates/agent_servers/src/acp/{v1,v2,transport,session_updates,debug_log}.rs` |
| Thread 数据模型与事件处理 | `crates/acp_thread/src/acp_thread.rs`、`connection.rs`、`content.rs`、`prompt_capabilities.rs` |
| 子 Agent 关联模型 | `crates/acp_thread/src/subagents.rs` |
| 连接存储 | `crates/agent_ui/src/agent_connection_store.rs` |
| 线程元信息持久化 | `crates/agent_ui/src/thread_metadata_store.rs` |

### 2.2 子 Agent 模型（最值得照搬）

`SubagentAssociation` 只保存「父会话怎么描述这个子会话」：

```rust
pub struct SubagentAssociation {
    pub title: Option<SharedString>,
    pub description: Option<SharedString>,
    pub can_cancel: bool,
    pub cwd: Option<PathBuf>,
    pub additional_directories: Option<Vec<PathBuf>>,
}
```

关键语义（见 `subagents.rs`）：

- `state` **不存关联里**，存在子会话自己的 Thread 上；父子关系只描述归属。
- 更新是 patch 语义：字段缺省 = 不变，`null` = 清除；capabilities 整体替换。
- `cwd` 与 `additional_directories` 独立继承：子会话没报就继承父会话，报了就以子会话为准。
- v1 只有在客户端声明 `subagents` 能力后才会收到 `subagent_update`；v2 每个会话都可能带子会话。
- 建立方式是「首次 update 即 announce」：父流上第一个 `subagent_update` 创建一个独立 Thread，继承父会话的 replay / 工作目录，注册进连接的 `sessions` 表，再登记到父线程的 `subagents` 表；后续 update 只做关联 patch。
- **释放子会话视图不等于关闭会话**（v2 `should_close_sessions_on_release = false`）：从 UI 移除只 detach，不向 Agent 发 close，避免误杀仍在运行的工作。
- v2 每个会话（含子会话）有自己的 `replay_complete` 标记；v1 用 `session/load` 响应边界区分历史与实时更新。回放期间收到的 `can_cancel` 属于历史授权，不生效；回放失败或被取消时要清空重放出来的子会话状态。

### 2.3 交互能力的取舍

Zed 对外部 Agent 不假设支持「执行中插话」：默认排队，等当前轮结束再发；可以立即取消。`steer` 只在能力明确支持时开放。这一点应直接落进 Workbench 的 Adapter 能力声明：

- `actions.steer = false` 时，运行中的发送进入主进程会话队列，UI 显示「排队中」，不伪装成插话。
- `actions.cancel` 与 `subagents.cancel` 分别门控；子会话能不能取消看它自己的 `canCancel`。

Zed 的工具状态机可以直接照搬：

```text
Pending → WaitingForConfirmation → InProgress → Paused
        → Completed | Failed | Rejected | Canceled
```

权限请求的结局是 `Cancelled | InterruptedByFollowUp | Selected`，其中 `Selected` 再细分「本次允许 / 始终允许 / 选择动作」。v2 在取消会话时不替 Agent 本地补答待处理权限（`answers_permission_requests_on_cancel = false`），Workbench 也应把「取消后权限请求如何收尾」交给协议，而不是自己做假设。

### 2.4 调试能力

Zed 有独立的 ACP Debug Log，记录 Client 与 Agent 之间的 JSON-RPC 请求、响应与通知。Workbench 应对应一个 **Agent Runtime 通信面板**（只读、按连接分页、秘密字段脱敏），而不是混在普通应用日志里。

### 2.5 协议依据表（规范要求 ≠ Zed 实现选择 ≠ Workbench 策略）

本文依据：本地克隆 `references/zed`，commit `c83be5b12dd520ce67c7ce22b5e53ebb2ee7ab0b`（2026-12-14），`agent-client-protocol = 5.8.0`，启用 `unstable_protocol_v2`。升级 ACP 时必须更新此 SHA 并重跑本表；**Zed 的实现细节不得当成协议强制要求**。

| 事项 | ACP 规范 | Zed 实现选择 | Workbench 策略 |
| --- | --- | --- | --- |
| v2 启用 | v1 / v2 均可协商 | v2 挂 beta flag，默认 v1，特定错误回退 | 默认 v1，v2 由 Adapter 显式开启 |
| 回退条件 | 需明确 unsupported 错误 | 仅 `UnsupportedVersion` / `InvalidInitializeResponse` 回退 | 采纳；其余错误直接失败 |
| 待定通知缓冲 | 未规定 | 1024 条 / 16MB | 同量级 + 超限日志 |
| 调试日志 | 未规定 | 2000 条 ring buffer | 同量级 + 字节上限 |
| 释放子会话 | 未规定 | v2 只 detach，不发 close | 采纳 |
| 取消待定权限 | 未规定 | 不代答（`answers_permission_requests_on_cancel = false`） | 采纳，交给协议 |
| 回放边界 | v2 `replay_complete` | 每会话一份；v1 用 load 响应边界 | 采纳 |
| 默认声明能力 | v2 默认 elicitation | 按版本声明不同集合 | 按真实实现如实声明（§4.2） |

---

## 3. 目标架构

```mermaid
graph TD
    UI[Renderer / Mobile UI<br/>Session List · Thread View · Agent Tree · Approval]
    Store[appStore.agentRuntimeSlice<br/>packages/agent-ui]
    IPC[IPC + preload<br/>agentRuntime.*]
    Gateway[Remote Gateway<br/>agent.session.*]
    Runtime[Agent Runtime Service<br/>Session Manager · Event Bus]
    Adapters[Adapter Registry<br/>native · acp · transcript]
    Native[local-agent worker<br/>现有 ReAct 运行时]
    ACP[ACP Connection<br/>process · JSON-RPC · negotiation]
    Transcript[cli-transcript<br/>只读文件索引]
    Host[Host Services<br/>fs · terminal · permission]
    Agent[外部 Agent<br/>CodeBuddy / Qoder CN / ...]

    UI --> Store --> IPC --> Runtime
    Gateway --> Runtime
    Runtime --> Adapters
    Adapters --> Native
    Adapters --> ACP --> Agent
    Adapters --> Transcript
    ACP <--> Host
```

### 3.1 分层职责

| 层 | 职责 | 不做什么 |
| --- | --- | --- |
| Connection | 进程生命周期、JSON-RPC、协议版本、session 路由、原始通信日志 | 不生产展示消息 |
| Session | 会话创建/加载/取消、会话队列、父子关系、能力快照 | 不渲染 UI |
| Thread Projection | 把协议事件归约成消息/工具/计划/审批/子会话快照 | 不直接写 UI 状态 |
| Event Store | 追加日志（先落盘后发布）、回放、快照、幂等归约、压缩与保留 | 不解释业务 |
| Host Services | 替 Agent 执行 fs / terminal / permission / elicitation / auth 请求 | 不替 Agent 做决策；MCP Server 转发按项目级配置注入（进行中） |
| Adapter | 探测、连接、能力声明、事件归一化 | 不假设所有 Agent 同构 |
| Repository | 按 Adapter 实现统一 get / list / subscribe 契约 | 不统一物理存储 |

### 3.2 Zed 概念 → Workbench 落点

| Zed | Workbench |
| --- | --- |
| `AgentConnectionStore` | `agent-runtime/connection/connection-store.ts` + `AgentConnectionKey` |
| `AcpConnection` / `AcpV2Connection` | `agent-runtime/connection/acp/acp-connection.ts` |
| `StdioProcess` + transport | `connection/process-manager.ts` + `jsonrpc.ts` |
| `AcpDebugLog` | `debug/acp-log-store.ts` |
| `AcpThread` | `sessions/thread-projection.ts` + `shared/agentRuntime/types.ts` 的 `AgentThreadSnapshot` |
| `AgentThreadEntry` / `AssistantMessage` / `ToolCall` | 扩展现有 `AgentUiMessage` / `AgentUiToolInfo`，不另造一套渲染模型；正文以 Content Block 补充，旧字段由块投影生成 |
| `SubagentAssociation` | `shared AgentSubagentAssociation`，落盘在父会话关联 + 子会话自描述 |
| `AcpThread.subagents` | `children: AgentSessionRef[]` + `sessions/session-tree.ts` + 会话树 UI |
| `PermissionRequest` | `ApprovalRequest`（新增 `source: 'acp'`、`kind: 'permission'`） |
| `SessionReplay` | `events/event-store.ts` 的 replay 状态与去重 |
| `ThreadMetadata` | ACP 会话 `meta.json`；本机 Agent 映射现有 thread summary |
| Agent Panel | 继续用 `pages/agent/` 与会话页，不新开第三套界面 |

### 3.3 目录建议

```text
src/core/shared/agentRuntime/
├── types.ts              # id / capabilities / session / thread / event
├── capabilities.ts       # 能力归一化与门控纯函数
├── sessionKeys.ts        # 复合键、父子键、排序与去重
└── eventMapping.ts       # 协议事件 → Thread 事件的纯映射（可单测）

src/core/electron/main/agent-runtime/
├── agent-runtime-service.ts
├── connection/
│   ├── process-manager.ts
│   ├── connection-store.ts
│   └── acp/
│       ├── acp-connection.ts
│       ├── jsonrpc.ts
│       ├── protocol-negotiation.ts
│       ├── session-updates.ts
│       └── terminal-updates.ts
├── adapters/
│   ├── adapter.ts
│   ├── native/            # 包装 LocalAgentService
│   ├── acp-qodercn/
│   ├── acp-codebuddy/
│   └── transcript/        # 包装 CliTranscriptService
├── sessions/
│   ├── session-manager.ts
│   ├── session-router.ts
│   ├── session-tree.ts
│   ├── thread-projection.ts
│   └── repository.ts       # AgentSessionRepository 的 native / acp / transcript 实现入口
├── events/
│   ├── event-store.ts
│   ├── snapshot.ts         # 快照生成、压缩与磁盘预算
│   └── event-bus.ts
├── host/
│   ├── filesystem.ts
│   ├── terminal.ts
│   ├── permission.ts
│   └── mcp.ts
└── debug/
    └── acp-log-store.ts
```

测试平台放在 `test/fixtures/acp-test-agent/`（真实 stdio JSON-RPC 的 Node 脚本，见 §9.4），不进 `src/` 生产包。

IPC / preload / renderer 按现有约定接入：

- `src/core/electron/main/ipc/registerAgentRuntimeIpcHandlers.ts`
- `src/core/electron/preload/invokeApi.agentRuntime.ts` + `subscriptions.ts`
- `src/core/renderer/stores/appStore.agentRuntimeSlice.ts`
- 会话列表与详情继续落在 `src/core/renderer/pages/agent/`，不新开第三套页面。

---

## 4. 契约与数据模型

### 4.1 标识与唯一性

三层身份分开定义，任何一层都不能用另一层的裸 id 代替：

```ts
export type AgentRuntimeProtocol = 'acp' | 'native' | 'transcript'
export type AgentRuntimeEnv = { kind: 'windows' } | { kind: 'wsl'; distro: string }

/** 进程连接身份：决定「能不能复用同一个子进程」 */
export interface AgentConnectionKey {
  agentId: string
  /** 未知项目（transcript 按 cwd 反查失败）为 null */
  projectId: string | null
  env: AgentRuntimeEnv
  cwd: string
  /** Adapter 配置指纹：command / args / env / 版本策略变化即视为新连接 */
  configFingerprint: string
}

/** 会话身份：map、事件、路由、审批、远程订阅、事件存储统一使用 */
export interface AgentSessionRef {
  agentId: string
  connectionId: string
  projectId: string | null
  /** Agent 自己的 session id；本机 Agent 用 threadId */
  sessionId: string
}
```

唯一性规则：

- **Connection**：`AgentConnectionKey`（含 `configFingerprint`）完全一致才复用进程；同一 Agent 在不同项目、不同 WSL 发行版、不同启动配置下必须是不同连接。`connectionId` 是 key 的稳定派生物（如 `sha256(canonicalJson(key))` 的短前缀 + 可读 agent 前缀），进程退出后仍用于定位历史会话。
- **Session**：以 `(agentId, connectionId, sessionId)` 为唯一键。外部 Agent 的 `sessionId` 只保证在自身连接内唯一；**禁止假设不同连接的裸 `sessionId` 不重复**，也禁止用裸 `sessionId` 做 Map key、事件字段或路由键。
- 父子引用、审批归属、排队项、远程订阅、事件存储一律使用完整 `AgentSessionRef`；`parentSessionId` 改为 `parent?: AgentSessionRef`。
- 跨 agent 的「转交」不是父子关系，另存 handoff 元信息。
- 连接失效不删除会话，也不改会话生命周期状态（见 §6.2），只更新连接的 Connection 维度。
- **ID 不能直接当路径**：存储目录不使用 Agent 提供的原始 `agentId / sessionId`。目录为 `safeSegment(agentId) / safeSegment(projectId ?? '_unknown') / <sha256(connectionId + '\0' + sessionId) 前 32 位>`，`meta.json` 保存原始 id 供调试与迁移。编码需处理 Windows 保留名（`CON`、`NUL` 等）、结尾点与空格、大小写不敏感冲突、长度上限以及路径分隔符与 `..`。

### 4.2 能力模型：Agent 能做什么 × Workbench 提供什么

两个问题分开建模，不能塞进同一个对象再做一次「取交集」：

```ts
/** Agent 自身能做什么 —— initialize 响应 + 我方策略逐项取交集 */
export interface AgentCapabilitySnapshot {
  protocol: AgentRuntimeProtocol
  protocolVersion?: 'v1' | 'v2'
  actions: {
    send: boolean
    steer: boolean
    cancel: boolean
    rename: boolean
  }
  history: {
    list: boolean
    load: boolean
    resume: boolean
    fork: boolean
    close: boolean
    subscribe: boolean
  }
  interactions: {
    permission: boolean
    question: boolean
    elicitation: boolean
    plan: boolean
    modes: boolean
    configOptions: boolean
  }
  subagents: {
    visible: boolean
    cancel: boolean
  }
  authentication: {
    terminal: boolean
    browser: boolean
  }
  // 来自 initialize 的 agentCapabilities.mcpCapabilities：能否消费 HTTP / SSE MCP Server
  mcp: {
    http: boolean
    sse: boolean
  }
}

/** Workbench 能向 Agent 提供什么 —— 按真实实现对 Agent 如实声明 */
export interface HostCapabilityAdvertisement {
  filesystem: { readTextFile: boolean; writeTextFile: boolean }
  terminal: { create: boolean; output: boolean; waitForExit: boolean; kill: boolean; release: boolean }
  permissions: { request: boolean }
  elicitation: { form: boolean; url: boolean }
  mcp: { forward: boolean }
}
```

约束：

- `AgentCapabilitySnapshot` 属于会话；`HostCapabilityAdvertisement` 属于连接，一次 `initialize` 一份，用于通信面板、诊断与「本机支持但该 Agent 未使用」的说明，不参与会话动作门控。
- Agent 能力来自 `initialize` 响应与我方策略的**逐项交集**；Adapter 不能放宽，策略只能收窄。
- ACP 的 `actions.rename` 对应官方 `sessionCapabilities.title`（`session/set_title`，早期草案名 `rename` 兼容）；用户改名成功写 `titleLocked`，Agent 的 `session_info_update` 与 `session/list` 结果不再覆盖用户标题。
- Host 广告必须与真实实现一一对应：声明了 `terminal.kill` 就必须能 kill 整个进程树；声明了 `writeTextFile` 就必须真的能写并备份。
- 未验证的 Agent 一律保守值：`steer=false`、`load=false`、`subagents.visible=false`；这是该 Agent 的能力快照，不代表 Workbench 侧能力缺失。
- Workbench 的 Host Services、会话树、事件存储、远程链路按完整能力实现；Agent 没有对应能力时只影响该会话的可用动作与降级路径。
- UI 与手机端只读这两个对象，不按 agent 名硬编码分支；新增第三方 Agent、MCP 服务或其他宿主能力时只扩展这两个对象，不改变能力归属。

### 4.3 Session 与 Thread 快照

状态拆成四个维度 + 独立认证（详见 §6.2），快照同时携带派生投影：

```ts
export type AgentConnectionStatus = 'starting' | 'authenticating' | 'ready' | 'disconnected' | 'failed'
export type AgentAuthState = 'unknown' | 'required' | 'authenticating' | 'authenticated' | 'failed'
export type AgentSessionState = 'active' | 'archived' | 'closed'
export type AgentReplayState = 'idle' | 'loading' | 'replaying' | 'live' | 'failed'
export type AgentDeliveryState = 'unknown' | 'sent' | 'acked'

export type AgentTurnState =
  | { status: 'idle' }
  | { status: 'queued'; queuePosition: number; operationId: string }
  | { status: 'running'; startedAt: number; operationId: string; delivery: AgentDeliveryState }
  | { status: 'waiting-approval'; requestId: string; operationId: string }
  | { status: 'completed'; finishedAt: number }
  | { status: 'failed'; finishedAt: number; errorCode: string; delivery: AgentDeliveryState }
  | { status: 'cancelled'; finishedAt: number }

export interface AgentSessionMeta {
  ref: AgentSessionRef
  parent?: AgentSessionRef
  title: string
  state: AgentSessionState
  /** 连接维度投影；断线不推进会话状态 */
  connection: AgentConnectionStatus
  auth: AgentAuthState
  turn: AgentTurnState
  capabilities: AgentCapabilitySnapshot
  cwd?: string
  createdAt: number
  updatedAt: number
  children: AgentSessionRef[]
  mode?: string
  configOptions?: AgentConfigOption[]
}

export interface AgentThreadSnapshot {
  session: AgentSessionMeta
  /** 正文来源：Agent 回放 or 本地事件日志（§6.4） */
  authority: 'agent' | 'local'
  replay: AgentReplayState
  messages: AgentUiMessage[]
  children: AgentSubagentLink[]
  pendingPermissions: AgentPermissionRequest[]
  plan?: AgentPlanSnapshot
  usage?: AgentUsageSummary
  queue: AgentQueuedTurn[]
}

export type AgentPlanSnapshot =
  | { kind: 'items'; items: AgentPlanItem[] }
  | { kind: 'markdown'; markdown: string; path?: string }

export interface AgentSubagentLink {
  session: AgentSessionRef
  association: AgentSubagentAssociation
}

export interface AgentSubagentAssociation {
  title?: string
  description?: string
  canCancel: boolean
  cwd?: string
  additionalDirectories?: string[]
}

export interface AgentQueuedTurn {
  operationId: string
  messageRef: string
  enqueuedAt: number
  state: 'queued' | 'sending' | 'delivery-unknown'
}
```

`packages/agent-ui` 的 `AgentUiMessage` 保持现有形状兼容，新增：

- `blocks: AgentContentBlock[]`：结构化正文（§4.4）。
- `permission?: AgentPermissionRequest`：权限请求卡。
- `subagentRef?: AgentSessionRef`：工具卡对应的子会话入口，替代只有 `transcriptPath` 的现状。
- `source?: 'native' | 'acp' | 'transcript'`：手机端标记消息来源与可交互性。

消息归属不放在消息上（同一条消息必然属于一个会话），统一由事件信封的 `sessionRef` 表达。

### 4.4 消息内容模型（Content Block）

`AgentUiMessage` 继续作为渲染投影，但正文必须由结构化 Block 组成，不能只存一段 `text`：

```ts
export type AgentContentBlockOp = 'append' | 'update' | 'replace'

export interface AgentContentBlockBase {
  /** 稳定块 id：优先协议 id（content index / toolCallId），否则由 (messageId, 序位, kind) 派生 */
  blockId: string
  kind: string
  status?: 'streaming' | 'complete' | 'failed'
}

export type AgentContentBlock =
  | (AgentContentBlockBase & { kind: 'text'; text: string })
  | (AgentContentBlockBase & { kind: 'image' | 'resource'; mimeType?: string; uri?: string; data?: string })
  | (AgentContentBlockBase & { kind: 'tool-call'; toolCallId: string; title?: string; rawInput?: unknown })
  | (AgentContentBlockBase & { kind: 'tool-result'; toolCallId: string; rawOutput?: unknown; isError?: boolean })
  | (AgentContentBlockBase & { kind: 'diff'; path: string; oldText?: string; newText?: string })
  | (AgentContentBlockBase & { kind: 'terminal'; terminalId: string; output: string; exitCode?: number })
  | (AgentContentBlockBase & { kind: 'reasoning'; text: string })
  | (AgentContentBlockBase & { kind: 'structured'; data: unknown; schema?: string })
  | (AgentContentBlockBase & { kind: 'unknown'; contentType?: string; raw: unknown })
```

规则：

- 流式更新定位到块：`{ messageId, blockId, op, block }`。`append` 只用于同一块的增量文本，`update` 改状态/元数据，`replace` 整体替换（工具结果、Diff 重算）。协议边界上禁止只有 `messageId + delta`。
- 未知块不丢弃：ACP 新增内容类型、无法识别的 `sessionUpdate`、工具输出中的非文本结构，都落成 `unknown` 块保存 `raw`；事件存储与远程链路原样透传，UI 显示「未知内容」占位并提供查看原始数据入口。
- `AgentUiMessage.text` 等旧字段由块投影生成，渲染组件只读投影；原始块保留在消息上，不因兼容旧聊天组件而丢失。
- 工具状态机保留原始 `ToolCallStatus`（§2.3），状态与 `rawInput / rawOutput` 分开存储，互不覆盖。

### 4.5 事件与归约

运行时事件一律包在会话信封里，禁止出现裸 `sessionId`；持久化记录在此基础上增加 `seq / eventId / schemaVersion`（§6.4）：

```ts
export interface AgentSessionEventEnvelope {
  sessionRef: AgentSessionRef
  event: AgentRuntimeEvent
}

export type AgentRuntimeEvent =
  | { type: 'session-updated'; session: AgentSessionMeta }
  | { type: 'turn-updated'; turn: AgentTurnState }
  | { type: 'connection-updated'; connection: AgentConnectionStatus; auth: AgentAuthState }
  | { type: 'message'; message: AgentUiMessage }
  | { type: 'message-block'; messageId: string; blockId: string; op: AgentContentBlockOp; block: AgentContentBlock }
  | { type: 'tool-updated'; tool: AgentUiToolInfo }
  | { type: 'plan-updated'; plan: AgentPlanSnapshot }
  | { type: 'permission-requested'; request: AgentPermissionRequest }
  | { type: 'permission-resolved'; requestId: string; approved: boolean }
  | { type: 'elicitation-requested'; request: AgentElicitationRequest }
  | { type: 'elicitation-resolved'; requestId: string; cancelled?: boolean }
  | { type: 'subagent-updated'; parent: AgentSessionRef; link: AgentSubagentLink }
  | { type: 'queue'; queue: AgentQueuedTurn[] }
  | { type: 'mode'; mode: string }
  | { type: 'config'; options: AgentConfigOption[] }
  | { type: 'usage'; usage: AgentUsageSummary }
  | { type: 'error'; errorCode: string; operationId?: string }

export function reduceThread(state: AgentThreadSnapshot, envelope: AgentSessionEventEnvelope): AgentThreadSnapshot
```

归约必须是**幂等**的：同一事件重放多次结果一致；`messageId / blockId / toolCallId / requestId` 相同的更新按 upsert 处理，不追加重复项。

### 4.6 数据访问契约（统一接口 ≠ 统一存储）

```ts
export interface AgentSessionQuery {
  agentId?: string
  projectId?: string | null
  state?: AgentSessionState[]
  cursor?: string
  limit: number
}

export interface AgentSessionRepository {
  get(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null>
  list(query: AgentSessionQuery): Promise<{ items: AgentSessionMeta[]; nextCursor?: string }>
  subscribe(ref: AgentSessionRef, listener: (envelope: AgentSessionEventEnvelope) => void): () => void
}
```

- `native`、`acp`、`transcript` 各有一个 Repository 实现：native 桥接 `local-agent` 的 `threads/`，acp 用 §6.4 事件存储，transcript 用现有索引缓存；**不为了统一而迁移现有数据**。
- Session Manager、IPC、Remote Gateway、手机只消费这个契约与统一数据模型；将来更换 Native Agent 的存储方式，不需要改桌面与手机。
- 列表必须分页（`cursor + limit`），首屏只回元信息，正文在打开会话时 `get`；超限显式报错，不静默截断。

---

## 5. 连接层

### 5.1 进程管理

- 按 `AgentConnectionKey` 启动子进程，`stdio` 承载 JSON-RPC；`stderr` 单独保留尾部，用于诊断启动失败。
- 运行环境显式使用项目环境：Windows 项目直接 spawn；WSL 项目经 `wsl.exe -d <distro>` 启动，`cwd` 做路径互译。禁止默认后端猜测。
- Windows 子进程的 `PATH` 会把 Git for Windows 的 `bin` 目录前置（并补 `CLAUDE_CODE_GIT_BASH_PATH` / `SHELL`）：系统 PATH 里 `C:\Windows\System32\bash.exe` 是 WSL 启动器，Agent 内部裸 `bash` 一旦命中它会冷启动整台虚拟机和整机卡顿。探测逻辑与 Host Terminal 共用 `agent-runtime/git-bash.ts`。
- 进程启动参数来自 Adapter 声明，例如：

```json
{
  "agent_servers": {
    "Qoder": {
      "type": "custom",
      "command": "qodercn",
      "args": ["--acp"],
      "env": {}
    }
  }
}
```

> `--acp` 是否被当前版本支持、走 v1 还是 v2，必须在 Adapter `probe()` 里实测。探测不到 ACP 只影响该 Agent 的能力快照（按 transcript 只读运行），不影响 ACP Adapter 本身随本次交付完整落地。

### 5.2 连接生命周期

```ts
export interface AgentConnection {
  readonly key: AgentConnectionKey
  readonly connectionId: string
  readonly status: AgentConnectionStatus
  readonly auth: AgentAuthState
  readonly protocolVersion: 'v1' | 'v2'
  readonly capabilities: AgentCapabilitySnapshot
  readonly hostAdvertisement: HostCapabilityAdvertisement
  authenticate(input: AgentAuthInput): Promise<AgentAuthResult>
  listSessions(): Promise<AgentSessionMeta[]>
  createSession(input: AgentCreateSessionInput): Promise<AgentSessionHandle>
  loadSession(sessionId: string): Promise<AgentSessionHandle>
  close(): Promise<void>
}
```

- 同一 `AgentConnectionKey`（含 `configFingerprint`）复用连接；会话并发由调度器与连接共同约束（§6.3）：ACP 每连接并发会话数取设置值（默认 4），native 仍按 1 串行交给本地 Agent 自己的 run 队列。
- 空闲 TTL 回收（默认 30 分钟，可配置）：打开已有会话、发送、取消与收到 Agent 通知都会 `touch` 续期；新对话只选 Agent 不建立连接，首条消息才拉起进程（元信息复用见 §6.3）。长轮次按心跳续期，避免正在跑的 Turn 被误杀。退出/崩溃只把连接标为 `disconnected / failed`，不推进会话生命周期，活动 Turn 保留运行快照（§6.2）。
- 热路径不做二次探测：`backendFor` 直接连接，连接失败后才探测并区分「不支持 ACP」；避免为了探测再起一个进程做 initialize 握手。
- 空闲回收后再次发送会重新拿 backend 并 `session/load` 恢复会话，不会向已关闭的连接发 prompt。
- 连接崩溃重启后，支持 `history.load` 的 Agent 走 `session/load`；否则用事件日志重建，并在 UI 标注「历史来自本地记录」。
- 认证独立于会话：`initialize` 返回的 auth methods 映射为登录动作（终端或浏览器）。未认证时连接处于「等待登录」而不是「失败」，UI 给入口但不后台静默重试。

Zed 的 `AgentConnectionStore`（`crates/agent_ui/src/agent_connection_store.rs:87`）每个 agent server 一项，状态是 `Connecting { shared connect task } | Connected { connection } | Error`；多个线程共享同一个连接引用，配置删除或检测到新版本时移除条目。Workbench 照此建模，但 key 增加 `projectId + env + configFingerprint`：同一个 Agent 在不同项目、不同 WSL 发行版、不同启动配置下不能共享同一个进程。

### 5.3 协议协商

Zed 的顺序是「先试 v2，特定错误才回退 v1」（`crates/agent_servers/src/acp.rs:137`）：

1. 若启用 v2（Zed 里是 beta flag），先发 `ProtocolVersion::V2` 的 `initialize`。
2. 只有 `UnsupportedVersion` / `InvalidInitializeResponse` 才回退；其余错误直接失败，不掩盖真实问题。
3. v2 收到 `LowerVersion` 或 v1-only 版本不匹配（错误码 `-32022`，`data.supported` 列出支持版本）时归为 `UnsupportedVersion`。
4. 回退后发 `ProtocolVersion::V1`，响应低于最低支持版本即失败。
5. 如果进程退出抢先于 SDK 完成，必须用通信日志里缓存的 `initialize` 交换结果做错误分类，不能统一报「进程退出」。

Workbench 的取舍：

- **默认 v1**；v2 由 Adapter 显式开启（Zed 自己都把 v2 放在 beta flag 后），并记录协商出的版本。
- v1 特性门控：`subagents` 需要客户端能力声明；`replay_complete` 用 `session/load` 响应边界。
- v2 特性：每个会话独立 `replay_complete`、会话级 config options、子会话 update、逐会话 `ResumeSessionRequest`（可带 cwd / additional directories / MCP servers / `replay_from`）。
- Agent 未声明的能力（load / resume / fork / close / additional directories）在连接层返回结构化 `unsupported`，不要由 UI 猜；Adapter 的调用路径本身仍然完整实现。

### 5.4 Session 路由

- 通知只带 `sessionId`，由 `session-router` 在连接内解析并包装成 `AgentSessionRef` 后再出连接层（§4.1）。
- 未知 session 的通知进入短期缓冲，等 `session/new` 或 `session/load` 完成后再回放。Zed 的缓冲上限是 1024 条 / 16MB（`crates/agent_servers/src/acp/session_updates.rs:52`），Workbench 按同样量级设置并记日志；超限直接丢弃，不能无界增长。
- `session/new` 响应后按 generation 回放缓冲，避免上一轮失败请求的迟到通知串到新会话。
- 子会话通知按父会话 `AgentSessionRef` 归组，但 Thread 状态仍写在子会话上。

### 5.5 通信日志

- 每个连接维护 ring buffer。Zed 的上限是 2000 条（`crates/agent_servers/src/acp/debug_log.rs:13`），Workbench 采用同量级并按字节设第二上限。
- 记录三类方向：`incoming` / `outgoing` / `stderr`；每条归类为 request、response、notification 或 stderr 行，带请求 id、方法、耗时、错误码。
- 额外缓存一次完整 `initialize` 交换和 stderr 尾部：进程启动失败时，这两份是唯一能解释「版本不符还是进程根本没起来」的证据。
- 对 `authorization`、`apiKey`、文件正文做脱敏；调试面板只读，支持按连接、会话、方法过滤，不把原始日志混入用户可见会话。

---

## 6. Session 与 Thread

### 6.1 事件映射

Zed 先把 wire 通知归一成 `InboundSessionUpdate`（`crates/agent_servers/src/acp/session_updates.rs:161`），再逐个 `apply` 到 `AcpThread`；Workbench 采用同一套路。下表按归一后的类别列映射，wire 名称以 v1/v2 schema 为准：

| ACP `sessionUpdate` | Thread 变化 | 说明 |
| --- | --- | --- |
| `replay_complete` | 回放边界 | v2 每个会话（含子会话）各一份；v1 用 `session/load` 响应边界 |
| `user_message_chunk` | user 消息 | 主要出现在回放；按 `MessageIdentity` upsert |
| `agent_message_chunk` | text 块 `append` | 定位到块（§4.4），90ms 合并；桌面可更细，远端按帧预算合并 |
| `agent_thought_chunk` | `reasoning` 增量 | 与正文分开；只有能力支持时显示思考块 |
| `session_message` | 系统/上下文消息 | 压缩摘要、提示等；对应现有 system 折叠卡 |
| `tool_call` / `tool_call_update` | 新工具项 / 状态更新 | 记录 `toolCallId`、`kind`、`title`、`locations`、`rawInput/rawOutput` |
| `tool_call_content_chunk` | 块级 `append / update / replace` | 文本、diff、终端、子会话引用等分块内容；按 `blockId` 定位，不重放整条消息 |
| 未知 `sessionUpdate` / 新内容类型 | `unknown` 块 | 保存原始数据，不丢弃（§4.4）；UI 显示未知内容占位 |
| `plan_items` / `plan_markdown` / `plan_removed` | 计划列表 | 支持 items 与 Markdown 两种形态；未知 plan 类型退化为空 items 但保留 id |
| `terminal` | Host 终端更新 | 输出分片先入 pending，再按顺序交给 Agent |
| `usage` | 用量 | 进入会话统计，不写消息 |
| `subagent_update` | 子会话关联 | v1 需客户端声明 `subagents`；v2 默认 |
| `state` / `notice` / `compaction` | 会话状态、提示、压缩 | 压缩与提示对应现有分隔行/系统卡 |
| `current_mode_update` | 会话模式 | 能力 `modes` |
| `config_option_update` | 会话配置 | 能力 `configOptions` |
| `available_commands_update` | 斜杠命令 | 解析成输入框候选；Agent 未声明可执行时置灰并说明 |
| `session_info_update` / `cursor` | 标题、时间、游标 | 未加用户锁时用标题更新会话 meta；原始通知仍透传留存 |
| `session/request_permission`（请求，不是通知） | 权限请求 | 经 Host Services 转审批通道 |
| `elicitation/create`（请求） | 表单/URL 提问 | 可选能力；表单字段不支持时拒绝必填项、剔除可选项 |

### 6.2 状态机（四维拆分 + 独立认证）

一个 enum 装不下连接、生命周期、轮次与回放，拆成四个维度（类型见 §4.3）：

| 维度 | 状态 | 说明 |
| --- | --- | --- |
| Connection | `starting → authenticating → ready → disconnected / failed` | 只描述进程连接 |
| Session | `active / archived / closed` | 生命周期；`disconnected` 不是会话状态 |
| Turn | `queued / running / waiting-approval / completed / failed / cancelled` | 每会话同时最多一个执行中 Turn |
| Replay | `idle / loading / replaying / live / failed` | 回放阶段，不改变 Turn |
| Auth | `unknown / required / authenticating / authenticated / failed` | 独立管理，不塞进连接或会话 |

- 连接 `disconnected` 时，正在运行的 Turn 保持 `running`（带 `delivery / startedAt` 快照）；重连后按 Agent 能力恢复或显式标记中断。**不允许因为短暂断线就把 Turn 丢成 `unknown` 或结束会话。**
- 会话列表徽标由四维派生（如「运行中 · 重连中」「等待审批」「只读」），不往 `AgentSessionMeta` 塞合并状态。
- 工具状态采用 Zed 的 `ToolCallStatus` 语义：`Pending → WaitingForConfirmation → InProgress → Paused → Completed | Failed | Rejected | Canceled`。现有 `AgentUiToolStatus` 是展示层缩写，映射时保留原始状态，避免「等待确认」被误显示成「运行中」。
- 会话终态只由协议终态、取消确认或显式 close 推进；连接退出不结束 Turn，只更新 Connection 维度。
- **无响应收尾兜底**：部分 Agent（CodeBuddy 2.191.1）输出完成后只发 `session_info_update`（`_meta['codebuddy.ai/agentPhase']=idle`），不回 `session/prompt` 响应。Adapter 通过 `turnPhaseOf` 声明相位映射，连接层在「本轮已看到活动相位、随后收到同一 `messageRequestId` 的 idle」时本地结算为 `end_turn`（正常响应仍优先，不向 Agent 补发取消）；`cancel` 后 5s 未确认同样本地结算，避免调度器被挂死请求永久卡住。
- 运行中发送：`steer=true` 走插话；否则进入主进程会话队列（§6.3），等当前轮结束再发。

### 6.3 队列与操作幂等

- **并发**：每个会话同时最多一个执行中 Turn（严格串行）；每个连接同时运行的会话数由 Adapter 声明（`concurrency.sessions`），ACP 由设置项「并发会话数」给出（1–12，默认 4，派发前实时读取），未声明按 1 处理。超出上限的会话按最早入队公平排队，不抢占运行中的 Turn。
- **调度**：会话内 FIFO；跨会话按「最早入队 Turn」公平调度，运行中的 Turn 不被抢占。
- **持久化**：排队项独立写 `queue.jsonl`（含 `operationId / messageRef / attachments / enqueuedAt / state`），不进事件日志；重启后 `queued` 项继续排队，`sending`（已交给 Agent 但未收到确认）项一律标成 `delivery-unknown`，由用户选择重发或丢弃，**禁止重启后自动重复发送**。
- **operationId**：发送、插话、取消、审批应答、队列撤回都携带 `operationId`；同一 id 重复提交返回上次结果，不重复派发；取消用 `operationId` 精确定位 Turn，过期操作返回 `no-op`，不误伤新 Turn。
- **超时与失败**：发送超时（默认 60s）标 `failed` 并保留原文供重试；连接崩溃时执行中 Turn 按 `delivery-unknown` 处理，不自动重发。
- **撤回**：只能撤回 `queued` 项；`running` 项只能走 `cancel`，且 `cancel` 与「新的权限请求」竞争时以协议返回顺序为准（场景见 §9.4）。
- **用户消息**：ACP 实时 prompt 不会回显 `user_message_chunk`（该通知主要出现在回放），宿主在派发 Turn 时把用户输入写成 `user` 消息事件（含附件/文件/上下文备注）；运行中收到的 `user_message_chunk` 只是同一 prompt 的回显，直接丢弃避免重复。刷新、重开与远程都以宿主记录为准。
- **排队展示**：`sending` 是正在执行的当前 Turn，不计入「排队」数量；队列只列 `queued` 与 `delivery-unknown`，并带排队正文预览（`text`），不在 UI 里暴露内部 `operationId`。桌面输入框上方的排队面板与 native 项目队列共用同一组件，不在对话流里单独画排队卡。
- **模式偏好**：`setMode` 成功后按 `agentId` 写入 `preferences.json`，并回写 `agent_servers.json` 的 `default_config_options.mode`（内置 Agent 同样在文件里）；新建 ACP 会话、`session/load` 重开旧对话、断线重连后加载都会重新套用，偏好模式不在 `availableModes` 里时退回文件默认（内置缺省 `auto`）。桌面与手机共享同一份偏好，不会因为 Agent 在 `session/load` 回报 `ask` 而退回。桌面新对话在输入区改模式/模型时直接写这份偏好（`agent-runtime:set-preference`），不建会话、不连进程。
- **空闲首发**：发送前先探测进程内是否真有执行中的 Turn（`activeOperationId` / 调度器）；空闲（含重开后重放出的过期 `running`）直接派发，不先广播 `queued` 再改成 `sending`，避免首发消息闪一下「排队中」。

### 6.4 事件存储与持久化协议

Zed 的做法是：**本地只持久化 `ThreadMetadata`（标题、会话 id、agent id、时间、工作区、归档）和 draft prompt，正文不落盘，重新打开时让 Agent 用 `session/load` 重放。** 这依赖 Agent 一定支持 load。Workbench 面向的 Agent 参差不齐，所以多走一步：

- **能 load 的 Agent 仍以 Agent 重放为准**，本地事件日志只做增量订阅与断线兜底。
- **不能 load 的 Agent** 用本地事件日志重建，并在 UI 标注「本地记录，非 Agent 回放」。
- 两者都落同一份快照契约，`AgentThreadSnapshot.authority` 标明来源，UI 不需要猜测。

| Adapter | 权威数据 | 新增存储 |
| --- | --- | --- |
| native | `local-agent` 现有 `threads/` | 不复制；Adapter 只读映射 |
| acp | 优先 Agent 重放；本地事件日志兜底 | `<home>/.yworkbench/agent-runtime/<safe(agentId)>/<safe(projectId)>/<sha256(connectionId + '\0' + sessionId)[0..32]>/` |
| transcript | Agent 自己落盘的 JSONL | 只保留现有索引缓存，不新建权威副本 |

每个会话目录包含 `meta.json`（对应 Zed 的 `ThreadMetadata`，补充 `ref/parent/title/titleOverride/createdAt/updatedAt/interactedAt/cwd/additionalDirectories/archived/mode/configOptions`）、`events.jsonl`、`queue.jsonl`、`snapshot.json`。原始 id 只写进 `meta.json`，目录段处理见 §4.1。`auth` 是连接级认证状态投影到会话快照，不能反过来用会话字段改连接认证。

**实现口径（2026-12-14，ACP 会话可见性）**：

- `sessions/session-meta-store.ts` 实际写 `meta.json`：流式期间按 ref 防抖 400ms，轮次结束 / 创建 / 归档等稳定态立即落盘；dispose 前统一 flush。
- 启动时扫描全部 `meta.json` 恢复 ACP 会话目录，`listSessions` 与内存实时态、`history.list` 元信息按 `updatedAt` 合并；重启后不会出现「列表为空」。
- 打开会话仍优先 `session/load`（Agent 可用且支持时）；连接失败 / 不支持 / 项目路径失效时回落到「meta.json + events.jsonl」本地回放，快照标 `authority: 'local'`，遗留 `running` 轮次按 `interrupted` 收尾。
- `history.list` 只并入内存目录，供显式请求方（手机 `includeRemote`）当次查看；不再为外部发现的历史写 `meta.json`，桌面列表只展示本机已存元信息的会话。
- **load 回放不重复落盘**：`session/load` 期间 Agent 回放的历史通知先由连接层捕获，不直接进事件流；Session Manager 只有在本地事件日志为空（首次从 Agent 侧导入正文）时才把它们落成事件重建，本地已有历史时直接丢弃——否则 `append` 合并会把已有消息再追加一遍（实机可复现文字翻倍）。
- **晚到的历史回放（2026-12-15）**：CodeBuddy 会先回 `session/load` 响应、再按 `codebuddy.ai/historyReplay = start/end` 流式回放整段历史，连接层捕获不到。Adapter 按这对边界缓存回放通知：本地已有正文时整段丢弃，本地为空时才落盘导入；事件日志重放时同样跳过「本地已有历史」之后的回放块（修复旧日志里已经写入的重复片段）。start 之后迟迟没有 end（进程异常）或回放期间开始了新轮次时，按兜底时限结束回放，后续通知回到常规路径。
- **会话身份收敛（2026-12-15）**：重启 / 连接重建后，同一会话可能被重新推导出新的 `connectionId`，调用方（持久化 meta、手机）手里的旧 ref 会让内存查记录落空并抛 `Unknown agent session`。`sendPrompt` / `cancel` / 排队撤回与丢弃 / 归档改名等动作先精确匹配 ref，再按 `agentId + projectId + sessionId` 认领内存会话；`session/load` 成功后把持久化目录的旧 key 迁到实际 ref，`listSessions` 按 thread 身份去重，渲染层 `upsertSessionMeta` 同样收敛，列表不会出现新旧两条。
- 升级前只有 `events.jsonl`、没有 `meta.json` 的 ACP 会话：启动扫描时按首条事件的 `sessionRef` 回填最小元数据，旧会话同样重新出现在列表，打开后回放出真实标题与正文。
- **桌面不自动拉取 Agent 侧会话（2026-12-15）**：打开已有 ACP 会话不拉 `session/list`，会话列表完全来自本机已持久化的 `meta.json`，进页即可渲染，不依赖 ACP 可用性。手机端仍可用 `includeRemote` 显式拉取当次查看，打开的会话会正常落元数据。
- **新对话不预连 Agent（2026-12-15）**：选中 ACP Agent 不再 `warm` 连接、也不再提前 `session/new`。输入区的模式/模型清单取最近一次会话落下的 `availableModes/availableModels/configOptions`（Agent 列表的 `cachedSession`），当前值取该 Agent 的持久化偏好；在草稿里切换只写 `preferences.json`（`agent-runtime:set-preference`），不碰进程。首条消息发送时才 `session/new`，并在服务端统一套用偏好。没有历史会话或清单为空时不渲染这些控件，等首轮建会话后再出现。
- **`session/list` 归属过滤**：Agent 报告的会话若带 `cwd`，只有落在本连接根下（Windows 路径与 WSL 路径各用一份根比较）才收录，其余按跨项目条目丢弃；未带 `cwd` 的条目保留（老 Agent 只回 id/title）。
- **会话级 cwd**：`session/new` 可使用调用方给出的 `cwd` 与 `additionalDirectories`；`session/load`、`resume`、`fork` 沿用会话自己的 cwd（load 响应回传 cwd 时以其为准），重启后从 `meta.json` 的 `cwd` 恢复，缺省仍是项目根。
- **标题锁 UI**：`titleLocked` 投影到会话列表与头部（锁图标 + 「已由你手动命名」提示）；改名入口始终可用——Agent 未声明 `title` 能力时走纯本地改名，同样写锁。

事件记录统一封成：

```ts
export interface AgentStoredEvent {
  eventId: string            // 去重主键；native 由 (runId, index) 确定性生成
  seq: number                // 每会话单调、连续、无空洞
  schemaVersion: number      // 事件 schema 版本，破坏性变更必须递增
  sessionRef: AgentSessionRef
  source: 'native' | 'acp' | 'transcript'
  eventType: string
  receivedAt: number
  protocolEventId?: string   // JSON-RPC id / ACP update id（可得时）
  payload: unknown
}
```

持久化协议：

1. **先持久化，再发布**：事件先追加写入并确认落盘（批量 fsync，默认 50ms 一批，顺序不变），落盘成功后才向 UI / 远程广播；发布出去的事件一定能在日志里找到。
2. **崩溃恢复**：JSONL 最后一行可能只写了一半；启动时从尾部扫描，丢弃「无换行或 JSON 解析失败」的尾记录，记一条 `truncated-tail` 诊断（不重写历史、不截断中间行），再从最后完整 `seq` 继续追加。
3. **幂等**：重放/重投递按 `eventId` 与 `(sessionRef, source, protocolEventId)` 去重；`seq` 相同视为同一条。承诺是**至少一次接收 + 幂等归约**，不承诺端到端 exactly-once。
4. **权威性**：Agent 支持且 `load` 成功时，正文以 Agent 重放为准；不支持或回放失败时本地日志为准，快照标 `authority: 'local'`。本地字段（`titleOverride / archived / 草稿 / 队列`）永远以本地为准，冲突时不混写。
5. **子会话**：独立目录，`meta.json` 写 `parent: AgentSessionRef`；父会话事件日志另存 `subagent-updated` 关联。
6. **压缩与清理**：事件超过内存阈值（默认 2000 条或 8MB）时生成 `snapshot.json`（`snapshotSeq` + 归约快照）并清空内存事件；单会话在轮次结束、无排队/挂起交互且空闲超过 10 分钟后，主进程会把内存事件压缩落盘并卸载完整会话快照，只留轻量休眠元信息，再次打开或收到迟到通知时按需从事件存储恢复（`seq` 从 `snapshotSeq` 续接）。全局磁盘预算（默认 512MB）按「已归档、最久未用」顺序回收；活动会话与未完成 Turn 永不回收。手机缓存回收不影响桌面权威数据。
7. **schemaVersion 迁移**：旧事件「能读就迁移、不能读保留原文并标注」，不静默丢弃。
8. **快照广播合并**：`event` 帧照常逐条实时发布；IPC / 远程的 `snapshot` 与 `session-meta` 按会话合并到一个窗口（默认 120ms）只发最新一份。流式期间每个 chunk 都推整份快照会把主进程的结构化克隆和渲染层重渲染拖垮，实时性由事件帧保证，快照只做补齐与兜底。

### 6.5 回放与去重

- `session/load` 回放期间标记 `replaying`，期间消息不触发「新消息」通知；收到 `replay_complete`（v2）或 load 响应完成（v1）后切回实时。
- **顺序保证**：load 响应必须在历史应用完成后才放行后续实时通知（Zed 的 `ordered_response`）；load 失败时先排空该连接的前景通知队列，避免旧回放串到新会话。
- 消息按 `MessageIdentity` upsert：v1 的 legacy 消息只追加分块，v2 的 keyed 消息按 id 原位更新；不能把同一 id 的内容反复追加成多条。
- 回放与本地事件日志可能重叠：按 `(sessionRef, messageId/blockId/toolCallId, kind)` 去重，保留首次出现时间；回放期间授予的取消权限属于历史，不生效。
- 重放失败或被用户取消时，丢弃重放出来的子会话运行状态与取消授权，但保留标题、关联和已有 transcript。
- 重启后没有 `load` 的 Agent，用事件日志 + 元信息重建；UI 标注「本地记录，非 Agent 回放」。
- 回放只重建消息与工具状态，不重放 Turn 历史；`AgentSessionMeta.turn` 只反映当前轮。
- `authority` 来源随快照下发，桌面与手机显示同一标注。

---

## 7. 子 Agent 与会话树

### 7.1 数据归属

- 父会话维护子会话注册表（`children: AgentSessionRef[]` + 每个子会话的关联元信息），子会话自身记录 `parent: AgentSessionRef` 并保留一份关联副本用于自描述。
- 运行状态只存在子会话自己的 `AgentThreadSnapshot`（消息、工具、计划、用量）；关联里不存 `state`。
- 第一个 `subagent_update` 是 announce：创建子会话、继承 replay / 工作目录、注册进连接路由表，再挂到父会话；后续 update 只 patch 关联。
- 关联更新遵循 patch 语义：缺省不变、`null` 清除、capabilities 整体替换。
- 工作目录：子会话未声明就继承父会话；`cwd` 与 `additionalDirectories` 各自独立继承。
- 从 UI 关闭子会话视图只 detach，不向 Agent 发 close；子会话是否还能继续运行由 Agent 自己决定。

### 7.2 UI

- 父会话中出现「子 Agent」行/卡，显示标题、描述、状态、步数；点击进入子会话时间线。
- 子会话不是弹窗里的文本，而是可路由的会话视图；返回时父会话保持原位。
- 取消按钮只在 `association.canCancel && capabilities.subagents.cancel` 时出现。
- 会话列表可选「树形」视图；默认仍按最近活动平铺，但有 `parent` 引用的会话显示归属。

### 7.3 远程

- `agent.sessions.list` 返回 `parent` 引用与子会话数量；手机端展开树。
- 子会话正文走同一 `agent.session.history`；迁移完成后删除专用的 `agent.subagent.transcript` 方法，不再维护第二套子会话读取链路。

---

## 8. Host Services 与能力

### 8.1 对 Agent 暴露的能力

Host Services 的实现保留：文件读写与备份、Host Terminal 全生命周期、权限审批、Elicitation 表单/URL、Modes / Config Options、认证流程。2026-12-15 收敛：ACP 模式下 fs / terminal 不再对 agent 声明——agent 一律使用自身内置的 bash / read / write 工具，Workbench 只承接它显示不了、必须 Client UI + 双向回传的交互（权限、`ask_user` / Elicitation）。`buildAcpClientCapabilities` 不再输出 fs / terminal，`HostServices.advertisement()` 的对应字段恒为 false；fs / terminal 实现代码仍留在 HostServices 门面，但合规 agent 不会经 ACP 调用。MCP Server 转发按项目级配置注入 `session/new` / `session/load` 的 `mcpServers`（2026-12-14 修正：做完整实现，进行中；落地前仍传空数组保证协议合法）。对 Agent 声明的 client 能力必须与真实实现一一对应：对外声明的能力（MCP / Elicitation）Workbench 必须真的实现。Zed v1 会声明 fs、terminal、auth、session config、elicitation、subagents、plan；v2 默认只声明 elicitation，subagents/plan 属于协议默认能力。Workbench 按自身已实现能力如实声明，Agent 侧没有对应能力时由会话快照降级显示，而不是在 Host 侧缺一块。

| ACP Client 方法 | Workbench 实现 | 约束 |
| --- | --- | --- |
| `fs/read_text_file` | `project-file` / `local-agent/file-access` 规则 | 项目内直读；项目外需显式附件或审批 |
| `fs/write_text_file` | `local-agent/file-ops` + 写前备份（内容 + 元数据，可列表 / 恢复） | 项目内复用全局与项目级排除规则，命中直接 denied；项目外审批；链接 / 超大对象跳过备份并在审批卡提示不可撤销；撤销入口在 ACP 工具卡展开区 |
| `terminal/create` 等 | 独立 Host Terminal 注册表；命令按一行 shell 命令执行（Windows 原生 Git Bash、WSL 项目用发行版 bash、其它平台 `sh -c`），项目环境判定与 `run_command` / shell-pool 共用 | 命令是否执行由 Agent 权限模式主导（Always Ask 由 Agent 先发 permission）；host 只硬拒 critical 命令、并对项目外 cwd 单独审批；不并入用户终端列表；手机不开放任意终端；spawn 失败以 JSON-RPC 错误回传 Agent，不能崩主进程 |
| `session/request_permission` | `approval-service`（`source: 'cli'`，审批 id 绑定会话） | 选项映射 allow once / always / reject；`always` 只在本会话记住；危险请求不暴露 `allow-always`；审批 600s 过期、取消 / 断线后自动作废 |
| `elicitation/create` | 表单 / URL 提问卡 | 只支持能渲染的字段；必填项不支持时返回参数错误，可选项从表单剔除 |
| MCP Server 转发 | **进行中**（2026-12-14 修正，另一 agent 先落基础版）：读取 user / project 作用域配置，注入 `session/new` / `session/load` 的 `mcpServers`；未配置时传空数组 | 只转发当前项目 / 会话允许的 Server；凭据独立存储，不进命令参数、事件日志或通信面板；配置变更的生效方式随实现定稿 |
| `authenticate` / auth methods | 终端或浏览器登录流程 | 登录状态独立于会话；失败可重试，不在后台静默重试 |
| `session/set_mode`、`set_config_option` | 会话元信息 + UI 控件 | 能力 `modes` / `configOptions`，切换对后续动作生效；`set_mode` 的可用性同时认 initialize 声明与 `session/new` / `session/load` 返回的模式清单（真实 Agent 常只给后者），`set_config_option` 只认 initialize 声明的 `configOptions`；`config_option_update` 仅表示 Agent 会广播当前档位（如 Qoder CN），未声明能力时不渲染可切换控件，当前模式从 `currentModeId` 读取 |
| 会话建立前到达的通知 | 缓冲后回放 | 连接按 sessionId 缓冲 `session/update`，`session/new` / `load` 结束后回放；SessionManager 若尚无记录先登记空记录，避免 `Unknown agent session` 未捕获 rejection |

**MCP Server 配置与转发（2026-12-14 定稿，本地存储）**：

- **配置只存本地**：user 级为全局配置；project 级按 projectId 存 `userData`。不读取仓库内配置文件（避免恶意仓库定义 `command` 造成任意执行）；如未来要支持仓库级配置，必须先加「打开项目信任闸」，一期不做。
- **作用域与去重**：user 全局生效；project 只注入当前项目；`enabled: false` 跳过；同名 Server 由 project 覆盖 user。
- **凭据**：env / headers 中的密钥走 `secret-store`，配置只存引用；事件、日志、远程帧经 `sanitizeMcpServersForLog` 脱敏。
- **注入**：`session/new` 与 `session/load` 使用同一配置来源；未配置的项目传空数组（协议要求）。配置变更**仅对新会话生效**，不改写已建立会话（一期不做重连重建）。
- **进程归属**：ACP 模式下 MCP Server 由 Agent 按传入配置自行拉起，Workbench 不管理其子进程。
- **host `mcp/servers`**：先按官方 schema 核对方法名与语义再决定去留；核对前不写进能力广告（G0 教训）。
- **手机端**：不提供 MCP 配置与展示；远程事件已脱敏。
- **内置浏览器 MCP（应用自有 Server）**：Agent 声明 `mcpCapabilities.http` 且内置浏览器已开启时，`session/new` / `session/load` 额外注入 `workbench-browser`（HTTP 形态，loopback + 每会话 Bearer token）。工具即本机 Agent 的 `browser_*` 工具，执行仍走浏览器服务与统一审批；token 绑定 `{ projectId, projectPath, tab scope }`，跨会话互不串 tab。Agent 未声明 http 或浏览器关闭时不注入，保持原空数组语义。

### 8.2 安全威胁模型

Host Services 是本架构最大的攻击面。**命令分类 + 用户审批是风险控制，不是操作系统级沙箱**；产品说明与文档不得把两者混为一谈。

| 风险 | 机制 |
| --- | --- |
| 路径越界 | 规范化 → realpath → 解析符号链接 / Windows Junction → 对 `cwd + additionalDirectories` 做 containment；Windows 大小写不敏感比较；`..`、UNC 与 `\\?\` 前缀单独处理。Host fs / terminal / 备份恢复的允许根按协议 `sessionId` 限定到会话所属项目与会话 cwd；会话不可识别时改用发起请求的 ACP 连接作用域（连接 `projectId` 与会话 cwd），仍无结果返回空根并拒绝，绝不回落任意项目列表：`resolveContainedPath` 会对每个根做 realpath，不能把全部项目根（含 `\\wsl.localhost`）都传进去，否则每次工具请求都会冷启动 WSL |
| 检查与写入之间路径变化（TOCTOU） | best-effort：读在打开句柄后从同一句柄读取；写先校验父目录 realpath，打开目标后用 `fstat` 与打开前 `lstat` 比对 dev/ino，再写同一句柄。不承诺完全句柄级校验（Windows 无 `GetFinalPathNameByHandle` 封装），Windows 仍有极小剩余窗口 |
| Shell 绕过文件权限 | 终端是文件系统之外的第二条执行通道：`cd ..`、`rm`、重定向都能绕开 `filesystem.ts`。终端边界 = Agent 权限模式（Always Ask 由 Agent 发 permission）+ host critical 拒绝 + 项目外 cwd 审批；文档必须明确它不等同于沙箱，真正隔离需要 OS 级方案（后续项，不在本轮承诺） |
| 子进程遗留 | Windows 用 `taskkill /T`；POSIX / WSL 用进程组（`setsid + pgid`），随 release / cancel / 连接退出整树回收；启动时做孤儿进程清扫 |
| MCP 凭据泄漏 | 项目级 MCP 转发进行中：凭据独立存储，日志 / 通信面板经 `sanitizeMcpServersForLog` 脱敏；未配置的项目仍传空数组 |
| 权限滥用 | 审批绑定 `{ sessionRef, operationId, 资源（路径/命令）, 过期时间 }`；应答只对这条操作生效；取消/断线后过期审批自动作废；危险命令不允许「始终允许」 |
| 恶意 / 超量工具输出 | 单块与单事件大小上限（默认单块 1MiB、单事件 4MiB），超限截断并标注；输出流做背压与合并；不直接信任外部内容，渲染层禁止执行输出里的脚本或自动打开 URL |

- 写文件前备份（文件 + 元数据，记原始路径 / 会话 / 大小 / sha256），沿用现有撤销/检查点思路；无法备份的对象（超大、链接）跳过备份并在审批卡标记不可撤销。
- 项目内写入复用本地 Agent 的 `isWritablePath` 与项目级排除规则（只作用于写，D9）；命中直接 denied，不提供审批绕过。
- 终端命令的执行权限以 Agent 的 session mode 为准（Always Ask 由 Agent 发 `session/request_permission`）；host 只用 `classifyAgentCommand` 直接拒绝 critical 命令，并对项目外 cwd 单独审批，避免与 Agent 重复弹审批。
- 项目级 MCP 配置只存本地 `userData`（user 全局 + project 按 projectId），不读仓库文件；未来若引入仓库级配置，必须先加打开项目信任闸，一期不做（见 §8.1「MCP Server 配置与转发」）。
- Elicitation 的 URL 打开与表单提交都要显示来源与目标，不自动提交；用户取消时按协议返回 Cancelled。
- 脱敏在**进入持久化之前**完成：事件日志、调试环形缓冲、远程帧统一走同一套 redactor；原始日志只做显式二次开启，且默认仍脱敏。
- 路径规则、终端 critical 拒绝、项目外 cwd 审批都在主进程统一实现，UI 与手机只消费结果，不自行判断安全性。
- 手机端只消费会话与审批，不新增任意 Shell / 文件写入口，遵守 `docs/reference/remote-mobile-boundary.md`。

---

## 9. Adapter

### 9.1 接口

```ts
export interface AgentAdapter {
  readonly agentId: string
  probe(): Promise<AgentProbeResult>
  connect(ctx: AgentConnectionContext): Promise<AgentConnection>
}

export interface AgentSessionHandle {
  readonly session: AgentSessionMeta
  prompt(input: AgentPromptInput): Promise<void>
  steer(input: AgentSteerInput): Promise<AgentSteerResult>
  cancel(): Promise<void>
  load(): Promise<void>
  resume(): Promise<void>
  fork(input: AgentForkInput): Promise<AgentSessionHandle>
  close(): Promise<void>
  setMode(modeId: string): Promise<void>
  setConfigOption(optionId: string, value: unknown): Promise<void>
  dispose(): Promise<void>
}
```

所有方法都在 Adapter 上完整实现调用路径；Agent 不支持时返回带 `errorCode` 的 `unsupported`，由能力快照让 UI 提前隐藏入口，而不是运行时才报错。`archive` 是宿主侧动作（只改本地归档索引），不依赖 Agent 能力，归 `session-manager` 管理。`prompt / steer / cancel / 权限应答` 的输入都携带 `operationId`（§6.3）；Adapter 把幂等语义透传给 Agent，或在上层拦截重复提交。

### 9.2 Adapter 交付清单

| Adapter | 协议 | 能力来源 | 交付要求 |
| --- | --- | --- | --- |
| `native` | 自有 worker | 固定能力：send / steer / cancel / load / subagents / permission | 包装现有 `LocalAgentService`，映射 run/thread 到统一会话；不改存储与 ReAct 循环 |
| `acp-qodercn` | 默认 v1；v2 协商路径同时实现，是否启用由实测结果决定 | `initialize` 响应 + 我方策略 | 完整实现 ACP 调用路径；`qodercn --acp` 的版本与子 Agent 支持按实测结果写入能力快照 |
| `acp-codebuddy` | 默认 v1；v2 协商路径同时实现，是否启用由实测结果决定 | `initialize` 响应 + 我方策略 | 同上；不具备的能力由能力快照门控，不影响 Adapter 交付 |
| `acp-custom` | v1（v2 由配置显式开启） | `initialize` 响应 + 我方策略 | 设置页追加任意 ACP CLI（对齐 Zed `agent_servers`）；id 稳定、command/args/env 可改；内置 Agent 不能被覆盖 |
| `transcript` | 文件 JSONL | list / history / subscribe，其余 false | 现有 `cli-transcript` 包装；明确声明只读，不伪装可交互 |
| `acp-claude` / `acp-codex` | 视官方适配器 | `initialize` 响应 + 我方策略 | 有 ACP 走 ACP；没有则继续走 transcript，同一会话模型下只是能力不同 |

外部 Agent 的能力差异是 Adapter 的职责，不是交付范围的变量：本次交付要求所有 Adapter 的调用路径、错误语义、能力快照与降级行为都完整实现，只有「该 Agent 实际支持什么」由实测决定。

### 9.2.1 用户自定义 ACP Agent

设置 → Agent → ACP 支持追加任意 ACP CLI。数据存在 `userData/agent_servers.json`（Zed `agent_servers` 同形），设置页只是这个文件的编辑器：

```json
{
  "agent_servers": {
    "Qoder CLI CN": {
      "id": "qoder-cli-cn",
      "type": "custom",
      "command": "~\\AppData\\Local\\nvm\\v25.8.2\\qodercli.cmd",
      "args": ["--acp"],
      "default_config_options": { "mode": "auto" }
    }
  }
}
```

- 文件是唯一事实来源：设置页保存走 `AGENT_RUNTIME_CUSTOM_AGENTS_SAVE` 整文件重写；用户直接手改后，主进程监听目录并热重载（invalid JSON / 半截保存时保留上一份可用配置），再广播 `AGENT_RUNTIME_AGENTS_CHANGED` 让各窗口刷新列表。
- 内置 Agent（`qodercn` / `codebuddy`）同样写在这个文件里（`type: "builtin"`，排在自定义之前）：`command` / `args` 以代码定义为准，手改无效；`default_config_options.mode` 是全应用共享的默认模式。文件缺失该条目时启动补写，当前默认 `auto`（Agent 未声明该模式时自动跳过，不阻塞会话）。
- 用户切换模式时同时写 `preferences.json` 与该文件的 `default_config_options.mode`（内置与自定义同口径）；`session/load`、空闲回收后的断线重连会重新套用这份全局模式，旧对话不会因为 Agent 回报 `ask` 而退回。
- 重写时保留手写的未知顶层键与条目字段（`cli_default_open_behavior`、`favorite_config_option_values`、`default_config_options.model` 等），只覆盖 `id` / `type` / `command` / `args` / `env` / `default_config_options.mode` / `enableV2` / `disabled`。
- `id` 是会话 ref / 连接键的稳定标识：文件里缺省时按名称派生，写入后固定；`native` / `transcript` / `qodercn` / `codebuddy` 为保留 id，配置不能覆盖；`label`（map key）改名只影响展示，不迁移历史会话。
- `command` 支持 PATH 名（按 `PATHEXT` 解析 `codebuddy` → `codebuddy.cmd`）、绝对路径与 `~/` / `~\` 用户目录；探测与真实启动共用同一套 Windows `.cmd` / WSL 启动逻辑，命令必须在对应项目环境里存在。
- `defaultModeId` 只在 Agent 声明了该模式、且用户没有自己的模式偏好时套用；内置条目的 `default_config_options.mode` 就是它的来源，缺省 `auto`。
- 描述符读取文件缓存：新增 / 停用 / 删除无需重启；`command` / `args` / `env` / `enableV2` 变化会关闭旧连接（连接指纹变化），只改 `label` / 默认模式则原地更新。
- 导入支持 Zed `agent_servers`、`{ "acpAgents": [...] }` 与裸数组三种格式；旧版 `config.agentRuntime.acpAgents` 只在文件首次创建时迁移一次。

| Agent 实际情况 | Workbench 行为 |
| --- | --- |
| 支持 ACP Subagent | 展示并管理真实子会话树，按 `canCancel` 取消 |
| 不支持 Subagent | 明确显示不可用，不伪造子会话 |
| 不支持 `steer` | 运行中发送进入统一队列，不伪装插话 |
| 不支持 `session/load` | 用本地事件记录重建，并标注「本地记录」 |
| 不支持 MCP / Elicitation / Modes | Host 能力仍在，仅该会话入口置灰或隐藏 |

### 9.3 探测

`probe()` 至少返回：

```ts
export interface AgentProbeResult {
  available: boolean
  binary?: string
  version?: string
  acp: boolean
  protocolVersions: Array<'v1' | 'v2'>
  errorCode?: string
}
```

探测结果缓存，但每次连接前重新校验版本；未知结果不影响只读 transcript 回退。

### 9.4 ACP Test Agent（协议模拟器）

内部测试平台，不是产品 Agent：一个可执行 Node 脚本（`test/fixtures/acp-test-agent/`），以 stdio 承载真实 JSON-RPC，按场景脚本扮演 ACP Agent。它和 fake transport 分工不同：fake transport 测连接层细节，Test Agent 测**整条 Adapter → Session → Thread → Host → Remote 链路**。

| 类别 | 场景 |
| --- | --- |
| 协议 | v1 / v2、协商回退、错误码、未知通知、未知 `sessionUpdate` |
| 消息 | 流式文本、reasoning、多模态、工具、Diff、计划、usage、structured 内容、未知块 |
| 宿主 | fs 读写（含越界）、terminal 全生命周期、permission、elicitation、MCP 转发（项目级，注入会话 `mcpServers`） |
| 故障 | 初始化崩溃、`session/new` 成功但响应丢失、回放中插入实时事件、父会话断开时子会话仍在运行、取消与权限请求竞争、MCP 返回超大数据、JSONL 最后一行只写一半 |

每个场景都要有断言（事件序列、四维状态、持久化结果）；同一套场景同时跑在 Test Agent 和真实 Agent（qodercn / codebuddy）上，差异记为能力快照而不是缺陷。即使厂商 Agent 不支持某能力，Workbench 侧实现也必须被 Test Agent 完整覆盖。

---

## 10. 桌面 UI

- 会话列表统一为一个入口：本机 Agent、ACP Agent、只读 transcript 同一列表，行上带来源徽标与能力提示。
- 详情页复用现有 `AgentConversation` / `AgentToolRunGroup` / `packages/agent-ui`，完整接入：
  - 消息、思考、工具状态机、Diff、终端输出、计划、用量、压缩与系统卡；
  - 子 Agent 行与会话树入口；
  - 权限请求卡与 Elicitation 卡（复用审批样式，来源标注 Agent 名）；
  - Modes / Config Options / 斜杠命令 / 认证状态；
  - 同一 Agent 把模式同时塞进 `modes` 与 `configOptions` 时（如 CodeBuddy 的 `mode / Permission Mode`），已有 `modes` 清单就只渲染模式下拉，配置项里的重复模式剔除，避免并排出现两个同值下拉。
  - 只读会话的输入区替换为说明，不显示可点的发送按钮。
- 运行中发送按能力分流：可插话 → 现有插话；不可插话 → 进入统一队列并标注「当前 Agent 不支持插话」。队列在输入框上方用与 native 项目队列相同的排队面板展示 `queued / delivery-unknown` 与撤回 / 置顶 / 丢弃动作（`sending` 是当前轮，不排队）。
- 未知内容块显示占位卡，提供「查看原始数据」；不静默吞掉协议里的新内容类型。
- 会话列表徽标由四维状态派生（运行中 / 重连中 / 等待审批 / 只读），不读合并状态字段。
- `AgentTree` 视图与平铺列表共用同一数据源；树只在存在父子关系时才有意义。
- 通信面板从设置页与会话诊断入口可达，按连接与会话过滤。

---

## 11. 远程协议与手机

### 11.1 方法合并

协议版本升级，统一为 `agent.sessions.*` / `agent.session.*`：

| 旧方法 | 新方法 |
| --- | --- |
| `cli.sessions.list` | `agent.sessions.list`（带 `source` 与能力） |
| `cli.session.history` | `agent.session.history` |
| `cli.session.subscribe` | `agent.session.subscribe` |
| `agent.threads.list` | `agent.sessions.list` |
| `agent.threads.history` | `agent.session.history` |
| `agent.snapshot` | 保留为批量快照入口，DTO 改为统一会话 |
| `agent.subagent.transcript` | `agent.session.history`（子会话 `AgentSessionRef`） |
| `agent.create` / `send` / `steer` / `cancel` | 保留语义，参数统一为 `sessionRef`（§4.1） |
| `agent.threads.rename` / `archive` | 统一到 session 方法 |
| 新增 `agent.session.load` | 手机打开旧会话时按能力触发 load；不支持则读本地事件记录 |
| 新增 `agent.agents.list` | 手机新建会话前选择目标 Agent（native / ACP 可用性） |
| 新增 `agent.session.mode.set` / `agent.session.model.set` / `agent.session.config.set` | 能力支持时下发；不支持时手机隐藏入口。默认值取同一份 `preferences.json`；手机新建会话仍先建会话再拿清单，桌面新对话改为复用缓存清单（见 §6.3） |
| 新增 `agent.session.ack` | 手机上报最后应用的 `seq`，作为断线补发起点（§11.4） |

### 11.2 事件合并

| 旧事件 | 新事件 |
| --- | --- |
| `cli.message` | `agent.session.message` |
| `agent.message` / `message-delta` | `agent.session.message` / `agent.session.message-block` |
| `agent.status` | `agent.session.status` |
| `agent.subagent*` | `agent.session.subagent` |
| 队列 | `agent.session.queue` |
| 模式 / 配置 / 认证 | `agent.session.mode` / `agent.session.config` / `agent.session.auth` |
| 审批 | 复用 `approval.*`，请求携带 session 归属 |

所有事件统一包在 `SessionEventEnvelope`（`seq + eventId + sessionRef + event`）中传输与去重，见 §11.4。

### 11.3 行为约束

- 列表与快照必须带 `capabilities`；手机端据此隐藏插话、取消、子会话取消、模式/配置切换等入口。
- 非 `steer` Agent 的发送进入主进程会话队列，手机只显示排队项三态、撤回/重发动作；不要求手机自己维护队列。
- 只读 transcript 会话：手机保留只读详情与实时追加，不显示输入框。
- 认证状态随快照下发；登录动作默认在桌面完成，手机只展示状态与失败原因。
- `fork` / `close` 属于桌面操作：fork 产生新会话、close 终止运行，窄屏确认语义不足；手机端不下发入口，但会话快照仍携带完整能力。
- 新增方法仍遵守 `remote-mobile-boundary.md`：只读、只新增、只推进已有流程；不删除、不回滚、不开放任意 Shell。

### 11.4 断线续传（事件序号 + 快照）

```ts
export interface SessionSubscribeInput {
  sessionRef: AgentSessionRef
  afterSeq: number        // 客户端最后确认的 seq，0 表示只要快照
}

export interface SessionEventEnvelope {
  seq: number
  eventId: string
  sessionRef: AgentSessionRef
  event: AgentRuntimeEvent
}
```

- 订阅先回快照 `{ snapshot, snapshotSeq }`，再补发 `afterSeq` 之后的事件；两者用 `snapshotSeq` 对齐，避免历史与实时之间出现缺口。
- 手机重连携带最后确认的 `seq`；`afterSeq` 早于已压缩清理范围时，直接下发新快照并从其 `snapshotSeq` 继续，不报错。
- 同一事件重复推送由 `eventId` 去重；同会话事件保序，跨会话不承诺全局顺序。
- 渲染压力：增量按帧预算合并（沿用 90ms 合并）；客户端积压超过阈值（未确认 `seq` 落后 N 条）时，服务端暂停增量、改发快照，要求客户端重新对齐。
- 手机端在心跳或批量确认时上报最后应用的 `seq`（`agent.session.ack`），作为下次补发起点。

### 11.5 协议版本协商

- `packages/remote-protocol` 的 `PROTOCOL_VERSION` 随本次升级递增；信封 `v` 字段继续用 zod literal 校验。
- 握手时客户端上报自身版本与支持范围，服务端按 `[MIN_SUPPORTED, PROTOCOL_VERSION]` 判定；不兼容时用明确 close code（`upgrade-required`）+ 文案拒绝，不静默失败。
- 桌面与手机同仓库 ≠ 同时升级：配对信息记录客户端版本，桌面端在版本不兼容时提示「手机端版本过低」；过渡窗口内服务端保留上一版只读兼容，不长期双栈。
- 手机端不需要理解 ACP 版本；ACP v1/v2 协商只在主进程完成，远程协议只承载统一会话模型。

---

## 12. 调试与可观测

- **Agent Runtime 通信面板**：按连接查看 ACP 原始帧、协商结果、会话路由、错误码；默认脱敏。
- **事件日志**：每个会话的 `events.jsonl` 可被 UI 的「查看诊断」读取；不进入模型上下文。
- **连接健康**：启动失败保留 stderr 尾部与探测结果；UI 显示 `errorCode`，文案走 i18n。
- **测试探针**：事件映射与能力门控是纯函数，必须有单测；连接层用可注入的 transport 做 fake ACP 测试。
- **持久化诊断**：`truncated-tail`、`seq` 断档、压缩记录与磁盘占用进入诊断面板。

---

## 13. 实施清单（一次性完整交付）

交付范围不按「首版 / 以后」切分。内部按 `shared → Connection → Session → Thread → Adapter → Host → IPC/UI → Remote → Migration` 的依赖顺序集成，每层完成即接入测试；最终一次性交付本文列出的全部能力。任何模块没有对应验收测试，都视为未交付。

### 13.1 shared

- [ ] `agentRuntime/types.ts`：`AgentConnectionKey` / `AgentSessionRef`、`AgentCapabilitySnapshot` / `HostCapabilityAdvertisement`、四维状态、content blocks、session、thread、event、permission、elicitation、mode/config、usage。
- [ ] `agentRuntime/capabilities.ts`：归一化与门控（`canSteer`、`canCancelSubagent`、`canSend`、`canLoad`、`hostSupports`）。
- [ ] `agentRuntime/eventMapping.ts`：ACP sessionUpdate → `AgentRuntimeEvent`，含块级 op 与未知内容保留。
- [ ] `agentRuntime/sessionKeys.ts`：`AgentSessionRef` 规范化、`connectionId` 派生、安全路径段编码、父子键、排序、去重。
- [ ] `agentRuntime/contentBlocks.ts`：块 id 派生、块 upsert、流式 `append / update / replace`。
- [ ] `agentRuntime/eventEnvelope.ts`：`AgentStoredEvent` / `AgentSessionEventEnvelope` 类型、`schemaVersion` 规则。
- [ ] `agentRuntime/repository.ts`：`AgentSessionRepository` / `AgentSessionQuery` 契约类型。
- [ ] 单测：全部事件映射、块归约幂等、未知块保留、patch 语义、目录继承、未知能力降级、权限选项映射、elicitation 字段裁剪、路径段编码。

### 13.2 main connection

- [ ] `process-manager`：Windows/WSL 启动、cwd 互译、env 注入、stderr 尾部、退出回收、孤儿进程清理。
- [ ] `jsonrpc`：请求/响应/通知、id 管理、超时、取消、错误码透传。
- [ ] `protocol-negotiation`：v2 优先尝试、指定错误回退 v1、最低版本校验、initialize 交换缓存。
- [ ] `acp-connection`：initialize、authenticate、session/new、session/load、session/resume、session/fork、session/close、prompt、cancel、权限/elicitation 回调、terminate。
- [ ] `connection-store`：按 `AgentConnectionKey`（含 `configFingerprint`）复用、空闲 TTL、崩溃恢复、配置变更裁剪、退出时统一 shutdown。
- [ ] 认证独立状态机（`unknown → required → authenticating → authenticated / failed`），不与会话状态互相覆盖。
- [ ] 进程退出 / 取消 / release 统一按进程树回收（Windows `taskkill /T`、POSIX/WSL 进程组），启动时清理孤儿进程。
- [ ] 调试日志在写入与入缓冲前脱敏；原始日志仅显式开启。
- [ ] `debug/acp-log-store`：2000 条环形缓冲、incoming/outgoing/stderr、initialize 交换、stderr 尾部、脱敏。
- [ ] 测试：fake transport 覆盖协商回退、初始化失败分类、通知缓冲/generation、会话路由、auth 等待、断线恢复；实机 probe 测试覆盖 qodercn / codebuddy 能力快照。

### 13.3 session / thread

- [ ] `session-manager`：创建、加载、发送、插话、取消、队列、归档、认证状态、模式/配置切换；resume / fork / close 按能力转发，未声明时返回 `unsupported`。
- [ ] `session-router`：通知 → 会话，未知通知缓冲（1024 条 / 16MB），generation 回放，子会话路由。
- [ ] `thread-projection`：`reduceThread` 纯函数，覆盖消息、工具状态机、Diff、终端、计划、用量、权限、elicitation、压缩、提示。
- [ ] `event-store`：`AgentStoredEvent` 信封、先落盘后发布、尾行修复、按 `eventId` / `protocolEventId` 去重、幂等归约、快照压缩与磁盘预算、`schemaVersion` 迁移。
- [ ] `turn-scheduler`：四维状态（§6.2）、每会话串行、跨会话公平调度、`operationId` 幂等、队列持久化、`delivery-unknown`。
- [ ] `session-tree`：父子关联、announce、patch、目录独立继承、释放只 detach。
- [x] `meta.json` 持久化与启动恢复：ACP 会话重启后列表可见；打开优先 Agent load，失败用本地事件回放（`authority=local`）。
- [ ] 测试：回放重复与重叠、keyed upsert、子会话状态独立、取消权限历史失效、断线重建、队列在 steer 不支持时的行为、事件日志尾行修复、压缩后快照恢复、`operationId` 重复提交、崩溃后 `delivery-unknown`。

### 13.4 adapters

- [ ] `adapter` 接口与注册表（探测缓存、能力快照、unsupported 错误语义）。
- [ ] `native`：包装 `LocalAgentService`，映射 run/thread/子 Agent 到统一会话与 Thread。
- [ ] `acp-qodercn`：完整实现 ACP 调用路径；fake agent 集成测试 + 实机 probe/会话测试，实测 `--acp` 与 v1/v2。
- [ ] `acp-codebuddy`：完整实现 ACP 调用路径；fake agent 集成测试 + 实机 probe/会话测试。
- [ ] `transcript`：包装 `CliTranscriptService`，声明只读能力，实时增量订阅。
- [ ] `acp-claude` / `acp-codex`：按官方适配器实现；没有 ACP 时由 transcript Adapter 承接，能力快照不同但会话模型一致。
- [ ] 测试：同一组 Adapter 契约测试分别跑 native / fake-acp / transcript，断言能力字段、动作错误语义与降级路径。
- [ ] ACP Test Agent（§9.4）：场景矩阵接入 CI；同一套契约测试跑 Test Agent、fake-acp、native、transcript，并留出与真实 Agent 的对照结果。

### 13.5 host services

- [x] `filesystem`：读/写/备份/审批，复用现有路径 containment 与排除规则；外部路径审批；写前备份。
- [x] `permission`：ACP 选项 → `ApprovalRequest`（allow once / always / reject / action choice），`always` 仅会话内生效；取消时按协议收尾。
- [ ] `terminal`：完整实现 create / output / wait_for_exit / kill / release；独立注册表、critical 硬拒绝、项目外 cwd 审批、输出分片、超时、取消（命令是否执行由 Agent 的 session mode 决定）。
- [ ] `mcp`：**一期最小完整版**（2026-12-14 定稿，做完整项目级实现而非 demo）：配置存本地（user + 按 projectId），凭据走 `secret-store`；`session/new` / `session/load` 同源注入；project 覆盖同名 user；未配置传空数组；集成测试覆盖注入与脱敏。二期：配置变更重建连接、仓库级配置与信任闸、完整管理台；host `mcp/servers` 待官方 schema 核对后再定去留。
- [ ] `elicitation`：表单与 URL 两类；字段能力检测；必填不可渲染拒绝、可选剔除。
- [ ] `modes/config`：会话模式与 config options 的读取、切换、持久化，热更新到后续动作。
- [ ] `auth`：终端/浏览器登录流程、认证状态查询、失败重试入口。
- [x] 路径安全：realpath + 符号链接 / Junction 解析 + 大小写不敏感 containment；TOCTOU 用 best-effort 句柄校验（父目录 realpath + 打开后 dev/ino 比对）。
- [x] 进程树：release / cancel / 断线整树回收；启动孤儿清扫。
- [x] 输出上限与背压：单块 / 单事件上限、流式合并、截断标注。
- [x] 审批绑定：`{ sessionRef, operationId, 资源, 过期时间 }`，取消 / 断线后作废。
- [x] 脱敏前置：事件日志与远程帧入持久化前完成脱敏。
- [x] 测试：路径越界、排除规则、写前备份、审批映射、终端超时/取消/输出上限、表单裁剪、TOCTOU、Junction 逃逸、进程树回收、入库前脱敏。

### 13.6 IPC / preload / renderer

- [ ] `registerAgentRuntimeIpcHandlers.ts` + preload API + subscriptions：会话列表、快照、历史、发送/插话/取消、队列、归档、模式/配置、认证、调试日志。
- [ ] `appStore.agentRuntimeSlice.ts`：会话列表、快照、事件归约、能力门控、断线状态、队列状态。
- [ ] 会话列表统一入口与来源徽标；树形/平铺共用同一数据源。
- [ ] Thread 视图接入子 Agent 行与会话树、权限卡、Elicitation 卡、Diff、终端输出、计划、用量、压缩/系统卡、只读态。
- [ ] 输入区按能力分流：可插话 / 队列 / 只读；不支持的动作不渲染可点击入口。
- [ ] Modes / Config Options / 斜杠命令 UI；认证状态与登录入口；MCP Server 最小配置表单（user / project 作用域、启停、密钥编辑走显式弹窗；一期不做完整管理台）。
- [ ] Agent Runtime 通信面板（只读、过滤、脱敏）。
- [ ] i18n 文案（中英）与深浅色主题检查。
- [ ] 块级渲染与未知块占位（查看原始数据）；四维状态徽标由类型派生，不读合并状态字段。
- [ ] 队列卡显示 `queued / sending / delivery-unknown` 三态与对应动作（撤回 / 重发 / 丢弃）。
- [ ] 测试：事件归约到 UI 状态、能力门控、队列三态、只读会话无输入框、子会话导航、调试面板脱敏。

### 13.7 remote / mobile

- [ ] `remote-protocol` 版本升级：方法、事件、DTO、scope，覆盖会话列表/快照/历史/订阅、发送/插话/取消、队列、归档、模式/配置、子会话、审批。
- [ ] 网关路由与订阅服务统一到 `agent.session.*`；删除 `cli.*` 与重复的 `agent.subagent.transcript` 链路。
- [ ] 手机会话列表/详情合并，来源徽标与能力门控；树形子会话。
- [ ] 会话元信息以 `agent.session-meta` 广播（`transcript:read`），按「轮次状态 / 标题 / 归档 / 连接 / 认证」签名去重，手机不订阅正文也能刷新列表运行态；事件与快照仍按会话订阅精确投递。
- [ ] 非 steer Agent 的队列语义在主进程实现，手机只展示三态与撤回/重发动作。
- [ ] 审批事件带 session 归属，手机跳转到对应会话；Elicitation 复用同一审批/提问通道。
- [ ] 只读 transcript 会话保留实时追加，不显示输入框。
- [ ] 手机端 Modes / Config Options 在能力支持时可用，不支持则隐藏。
- [ ] 手机端不提供 MCP 配置与展示；远程事件中的 MCP 凭据保持脱敏。
- [ ] `agent.session.subscribe` 携带 `afterSeq`，快照 `snapshotSeq` 对齐，`eventId` 去重，积压超阈值转快照。
- [ ] `agent.session.ack` 上报最后应用 `seq`；`PROTOCOL_VERSION` 升级与 `[MIN_SUPPORTED, PROTOCOL_VERSION]` 握手、`upgrade-required` 关闭码。
- [ ] 测试：协议 schema/scope、能力门控、队列、审批路由、子会话历史、只读态、帧预算与分页。

### 13.8 migration

- [ ] 本机 Agent：`LocalAgentService` 的 run/thread 完整映射到统一 Session/Thread；现有消息、工具、审批、撤销、子 Agent 数据无需迁移。
- [ ] CLI transcript：`CliTranscriptService` 作为 `transcript` Adapter 接入统一列表；会话 id / cwd / 项目归属保持可反查。
- [ ] `agent-history`：保留历史检索与终端续聊；转交/派发不再承担实时会话模型。
- [ ] 远程协议与手机：删除 `cli.*`、`agent.threads.*`、`agent.subagent.transcript` 等旧链路与对应页面，统一到 `agent.session.*`。
- [ ] 配置迁移：旧 Agent 配置、会话元信息、归档索引、草稿与队列在升级后可读；无法映射的记录保留只读并标注。
- [ ] 测试：迁移前后的会话数量/标题/时间/归档状态一致；旧数据打开不报错；回滚路径明确。

### 13.9 验收矩阵

每个模块必须有对应测试；没有测试的模块不进入交付。

| 模块 | 单测 | 集成测试 | 端到端 / 实机 |
| --- | --- | --- | --- |
| shared 契约 | 事件映射、能力门控、patch/继承、去重、权限/elicitation 映射 | 由 Connection / Session 契约测试覆盖 | 由 Adapter / Host 实机场景覆盖 |
| Connection | JSON-RPC、协商回退、缓冲、日志脱敏 | fake transport 全流程、auth 等待、断线恢复 | qodercn / codebuddy 实机 probe + 会话 |
| Session / Thread | reduceThread、四维状态、队列调度、回放去重 | 事件存储 + 路由 + 子会话 | 重启恢复、长会话、断线重连 |
| Content Model | 块 upsert / 流式 op / 未知块保留 | 与事件映射、存储联动 | 真实 Agent 多模态与工具输出 |
| Event Store | 信封、去重、尾行修复、压缩 | 崩溃恢复、快照恢复、队列持久化 | 长会话、进程强杀、磁盘预算 |
| Security | 路径编码、审批绑定、输出上限 | TOCTOU / Junction / 进程树 | 真实 Agent 越界写；终端策略与审批生效（明确不受 fs 约束） |
| Test Agent | 场景脚本自校验 | 全链路场景矩阵 | 与 qodercn / codebuddy 结果对照 |
| Adapter | 能力快照、unsupported 错误 | 同一契约测试跑 native / fake-acp / transcript | 各 Agent 实机能力核对 |
| Host Services | 路径越界、备份、审批映射、终端超时、表单裁剪 | 文件读写 + 审批 + 终端 | 真实 Agent 请求 fs / terminal / permission / elicitation |
| MCP 转发 | 作用域过滤、同名去重、凭据脱敏、未配置空数组 | `app-services` 注入 → `session/new` / `session/load` → 真实 Agent | 项目级配置的会话只拿到本项目 Server；重启恢复的会话同样注入 |
| IPC / Renderer | 归约与门控 | 会话列表/详情/队列/子会话/调试面板 | 桌面完整操作路径 |
| Remote / Mobile | schema / scope / seq 续传 / 版本协商 | 网关方法 + 事件 + 审批路由 + 断线补发 | 手机与本机 Agent、ACP Agent、只读 transcript 三态操作 + 断网重连 |
| Debug | 环形缓冲、脱敏 | 按连接/会话过滤 | 一次完整 request/response/notification 可追溯 |
| Migration | 旧数据映射 | 升级后读旧配置/会话 | 升级、打开、归档、回滚 |

最终验收场景：

1. Qoder CN / CodeBuddy 经 ACP：能列出会话、实时消息、工具卡、Diff、终端输出、计划、用量、审批、取消；能力不支持的按钮不出现。
2. 子 Agent：父会话可见、可进入子会话、按 `canCancel` 取消；子会话状态独立；不支持子会话的 Agent 显示不可用而不是空白。
3. 重启应用：可加载的 Agent 走 `session/load`；不可加载的用事件日志重建并标注来源。
4. 本机 Agent 行为不回归：现有发送、插话、取消、审批、撤销、子 Agent 测试全过。
5. 手机端：本机 Agent、ACP Agent、只读 transcript 使用同一套列表/详情；只读会话没有输入框；协议方法全部带 scope 且有测试。
6. Host Services：真实 Agent 的文件读写、终端、权限、Elicitation、MCP 转发（项目级注入，配置只存本地、凭据不经日志/事件/远程帧）全部走通并留下审计记录。
7. 调试面板能看到一次完整请求/响应/通知，秘密字段已脱敏。
8. 断线续传：手机断网重连按 `afterSeq` 补齐；日志已压缩时自动换快照，不出现缺口或重复渲染。
9. 队列与崩溃：多会话排队公平、取消精确命中；发送后崩溃重启显示 `delivery-unknown`，不自动重发。
10. ACP Test Agent 场景矩阵全部通过，含初始化崩溃、响应丢失、回放竞争、取消与权限竞争、超大数据、JSONL 半行。

---

## 14. 风险与开放问题

- **能力差异 ≠ 交付缩水**：本次要求所有 Adapter、Host Services、会话树、远程链路与测试完整落地；某个 Agent 不支持某动作，只产生 `unsupported` 能力快照，不在 Workbench 侧砍掉实现。
- **接口与 UI 不算交付**：每个模块必须有单测 + 集成测试，关键链路（ACP、Host、Remote、Migration）必须有实机验收；只完成接口或页面视为未完成。
- **ACP 版本与开关未验证**：`qodercn --acp`、`codebuddy --acp` 是否存在、默认 v1 还是 v2，必须实机确认；未确认前不写死能力。Zed 的 v2 仍挂在 beta flag 后，说明 v2 生态成熟度有限，默认 v1 更稳。
- **load 支持差异**：Zed 依赖 Agent 重放正文；Workbench 面向的 Agent 可能不支持 load 或重放不完整，所以事件日志兜底是必需的，但不能反过来冒充「Agent 回放」。
- **子 Agent 支持差异**：v1 需要客户端声明 `subagents`，且 Agent 可能只给关联不给状态；UI 必须容忍「有子会话但状态未知」。
- **elicitation 字段差异**：表单/URL 提问的字段类型可能超出我们能渲染的范围；按「必填不可渲染就拒绝、可选就剔除」处理，不要静默丢字段。
- **协议事件差异**：不同 Agent 的 `sessionUpdate` 字段完整度不同，映射层必须允许缺省字段，不能因为一个字段缺失丢整条消息。
- **终端不是文件沙箱**：Host fs 的 containment 不约束终端命令；Agent 权限模式 + host critical 拒绝/项目外 cwd 审批是风险控制而非 OS 级隔离，产品说明不得混为一谈。终端不开放给手机。
- **日志体积与隐私**：ACP 原始帧可能包含文件正文与密钥，默认 ring buffer + 脱敏，落盘需显式开启。
- **外部 sessionId 不可信**：统一 `AgentSessionRef`；存储目录用哈希段，原始 id 只写 `meta.json`。迁移旧 `cli.*` 时保留原 `sessionId`，只加命名空间。
- **事件日志增长**：压缩与磁盘预算必须可观测（设置页显示占用）；压缩失败不影响写入，只延后回收。
- **协议依据漂移**：本文依据 Zed `c83be5b…`；升级 ACP 需更新 SHA 并重审 §2.5，避免把 Zed 实现选择当规范。
- **手机版本不同步**：同仓库不等于同版本；不兼容时用 `upgrade-required` 明确拒绝，不做静默降级。
- **Test Agent 的边界**：它验证 Workbench 侧实现与异常路径，不证明真实 Agent 行为；真实差异仍以能力快照记录。
- **旧协议兼容**：`cli.*` / `agent.threads.*` 的移除需要与手机版本同步；本仓库手机与桌面同仓，可直接升级版本号，不做长期双栈；不兼容时以升级提示关闭连接。

---

## 15. 与现有文档的关系

- 本文是 **Agent 运行时结构** 的参考文档；产品边界仍以 `docs/reference/remote-mobile-boundary.md` 为准。
- 总体模块说明在 `docs/reference/architecture.md`；本次交付必须同步在「AI Runtime」与「内置 Agent 的会话数据」之间补充一节，指向本文，并更新模块清单与典型工作流。
- 本机 Agent 的存储、记忆、审批细节继续以 `architecture.md` 与对应计划文档为准，本文不重复。

---

## 16. 修订记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1 | 2026-12-14 | 初稿：Connection / Session / Thread 三层，Adapter 与远程合并方案 |
| v1.1 | 2026-12-14 | 对照本地 `references/zed` 源码校正：v1/v2 协商与回退、pending 通知缓冲、调试环形日志、子会话 announce/release、回放边界与去重、持久化取舍 |
| v1.2 | 2026-12-14 | 改为一次性完整交付：删除 MVP 裁减表述；补齐 MCP、Elicitation、Modes / Config、Host Terminal、认证、resume/fork/close；新增交付原则、迁移清单与逐模块验收矩阵 |
| v1.3 | 2026-12-14 | 架构加固：能力双向拆分；`AgentSessionRef` / ConnectionKey 唯一性与路径哈希；结构化 Content Block 与未知块保留；Event Store 持久化协议（先落盘后发布、尾行修复、幂等归约、压缩、队列与 `delivery-unknown`）；四维状态与 `operationId` 队列语义；Host 威胁模型；远程 `afterSeq` 续传与版本协商；ACP Test Agent；`AgentSessionRepository` 数据契约；协议依据表（Zed commit） |
| v1.4 | 2026-12-14 | Host Terminal 落地 shell 执行：命令按一行 shell 命令执行（Windows 原生 Git Bash / WSL 发行版 bash / 其它平台 `sh -c`）；spawn 失败回传 JSON-RPC 错误，不再崩主进程；外部工具卡按协议 `kind` 显示图标并直接展示 title |
| v1.5 | 2026-12-14 | Host 方法名收口到 `host/methods.ts` 并修复 `terminal/release` 别名；Host Terminal 审批改为 Agent 权限模式主导：host 只硬拒 critical 命令、保留项目外 cwd 审批，移除与 Agent 重复的命令审批；桌面不再重复渲染权限提示卡 |
| v1.6 | 2026-12-14 | 定稿：应用级 MCP 转发不做（`mcpServers` 固定空数组，只用 Agent 自身 MCP）；TOCTOU 收窄为 best-effort（父目录 realpath + dev/ino 比对）；进程树 Windows 用 `taskkill /T`、POSIX/WSL 用进程组；不引入 ACP SDK |
| v1.7 | 2026-12-14 | 并行轨道 A–D 落地：`allow-always` 会话内生效、危险请求过滤、审批绑定会话 / 600s 过期 / 取消断线作废；Host 写入套用项目排除规则、备份元数据化并可列表 / 恢复、链接与超大对象审批标记不可撤销、TOCTOU 句柄级 best-effort；持久化事件入库前脱敏与单事件 4MiB 截断；POSIX / WSL 进程组回收（WSL 真机确认仅杀 `wsl.exe` 会残留，按 pgid 回收有效） |
| v1.8 | 2026-12-14 | ACP 会话持久化补齐：实现 `meta.json`（防抖 + 稳定态立即写），启动恢复会话目录；打开优先 Agent `session/load`，失败回落本地事件回放；`history.list` 结果同步落元数据，重启后不再出现空列表 |
| v1.9 | 2026-12-14 | 用户澄清：MCP 转发并非不做——要做完整的项目级实现（非可行版 / demo），协议侧注入 `session/new` / `session/load` 的 `mcpServers` 是必做项；`docs/todo/28` 的 G1 重新打开（另一 agent 先落基础版），能力表、安全模型与 §13.5 按「进行中」修正 |
| v1.10 | 2026-12-14 | ACP 会话改名对齐协议：能力位改读 `sessionCapabilities.title`（兼容早期 `rename`），新增 `session/set_title` 与 Adapter rename 通道，消费 `session_info_update`；用户改名写 `titleLocked`，防止被 Agent 自动标题与列表刷新覆盖 |
| v1.11 | 2026-12-14 | MCP 一期范围定稿（本地存储）：配置只存 `userData`（user 全局 + project 按 projectId），不读仓库文件；凭据走 `secret-store`；`session/new` / `session/load` 同源注入；project 覆盖同名 user；配置变更仅对新会话生效。二期：仓库级配置与信任闸、变更重建连接、完整管理台；host `mcp/servers` 待官方 schema 核对 |
| v1.12 | 2026-12-14 | ACP 稳定性与工作台一致性：Turn 无响应收尾兜底（`turnPhaseOf`：活动相位后再遇 idle 即 `end_turn`；取消 5s 本地结算）；`session/load` 回放捕获、仅本地无历史时落盘（修复重开正文翻倍）；远程新增 `agent.session-meta` 状态级广播；ACP 会话页与本机 Agent 对齐（右栏文件/Shell/浏览器、正文点文件聚焦、小铅笔内联改名） |
| v1.13 | 2026-12-15 | ACP 多对话能力补齐：每连接并发会话数接通设置（1–12，默认 4，派发前实时生效）；桌面打开/切换 Agent 自动拉 `session/list` 并落 `meta.json`；列表按 `cwd` 过滤跨项目条目；会话级 `cwd` 与 `additionalDirectories` 接通（load/resume/fork 沿用，重启从 meta 恢复）；`titleLocked` 投影到会话头部与列表 |
| v1.14 | 2026-12-15 | 会话恢复修复：识别 CodeBuddy `codebuddy.ai/historyReplay` start/end 的晚到历史回放并按边界缓存/丢弃/导入，事件日志重放时跳过已写入的重复回放块；重启或连接重建导致 `connectionId` 漂移时，发送/取消/排队等动作按 thread 身份认领会话，持久化目录与列表（含渲染层）收敛到实际 ref，不再抛 `Unknown agent session` |
| v1.16 | 2026-12-15 | ACP Agent 可配置：设置页追加任意 ACP CLI（对齐 Zed `agent_servers`，支持 default mode 与 JSON 导入）；配置存 `config.agentRuntime.acpAgents`，描述符实时读取、按连接指纹热更新；内置 Agent 固定不可覆盖，删除 Agent 保留本地历史 |
| v1.15 | 2026-12-15 | 配置项与会话目录口径修正：`session/set_config_option` 只认 initialize 声明的 `configOptions`，`config_option_update` 仅作只读广播（Qoder CN 不支持切换，UI 不再渲染可切换控件，避免 `Agent does not support session/set_config_option`）；桌面不再自动拉 `session/list`、外部发现的会话不再落 `meta.json`，列表只展示本机已存元信息的会话，进页即可渲染 |
| v1.17 | 2026-12-15 | ACP 输入与工具补齐：`session/prompt` 补附件文件/目录路径提示（之前 `files` 被整体丢弃）；解析 `promptCapabilities.image`，显式不支持时不再盲发 image block；新增内置浏览器 MCP（HTTP + 每会话 token），在 Agent 声明 `mcpCapabilities.http` 时注入 `session/new` / `session/load`，拖入的浏览器 tab 可直接由 `browser_*` 工具操作 |
| v1.18 | 2026-12-15 | 自定义 ACP Agent 改为文件存储：`userData/agent_servers.json`（Zed `agent_servers` 同形，支持 `~`/`~\`、裸命令与 `.cmd`）成为唯一事实来源，主进程监听手改并热重载、广播 `AGENT_RUNTIME_AGENTS_CHANGED`；设置页读写该文件并保留未知字段，旧 `config.agentRuntime.acpAgents` 只迁移一次 |
| v1.19 | 2026-12-15 | 新对话不再预连 Agent：选中 ACP Agent 不预热连接、不提前 `session/new`；输入区模式/模型清单复用最近会话落下的 `cachedSession`，初值取 `preferences.json`，草稿内切换只写偏好（`agent-runtime:set-preference`），首条消息发送时才建会话并套用偏好 |
| v1.20 | 2026-12-15 | 模式全局一致：内置 ACP Agent 也写入 `userData/agent_servers.json`（`type: "builtin"`，`default_config_options.mode` 缺省 `auto`，command/args 以代码为准）；切换模式同时回写该文件与 `preferences.json`；`session/load` 重开旧对话、空闲回收后的断线重连都会重新套用全局模式，不再被 Agent 回报的 `ask` 覆盖 |
| v1.21 | 2026-12-15 | Host 工具不再误启 WSL：fs / terminal / 备份恢复的允许根从「全部项目」收窄为当前会话所属项目 + 会话 cwd（会话不可识别时跳过休眠 WSL 项目），避免 `resolveContainedPath` 对 `\\wsl.localhost` 根做 realpath 冷启动发行版 |
| v1.22 | 2026-12-15 | Host 请求作用域修复：ACP 的 fs / terminal 请求带上发起连接的 `projectId` 与会话 cwd 作为 scope，Adapter 侧透传到 HostServices / 文件 / 终端；会话不可识别时不再回落项目列表（避免多项目同名仓库把 Bash 落到别的项目），无 scope 无会话时返回空根直接拒绝 |
| v1.23 | 2026-12-15 | ACP 提问能力实测与 MCP 兜底：实测 CodeBuddy 2.191.x 在 ACP 模式下不声明 elicitation、不发 elicitation/create（根因在上游，非 Workbench bug）；经内置 MCP 注入 ask_user 工具，走统一审批通道的 kind=question 复用 native 一题一题提问卡并阻塞等待回答。详见 `docs/reference/acp-codebuddy-question-capability.md` |
| v1.24 | 2026-12-15 | ACP 工具分工收敛：fs / terminal 实现保留但不再对 agent 声明（`buildAcpClientCapabilities` 去掉 fs / terminal，`HostServices.advertisement()` 对应字段恒为 false）；agent 一律使用自身内置 bash / read / write，Workbench 只保留权限与 `ask_user` / Elicitation 这类 Client UI + 双向回传的交互 |
