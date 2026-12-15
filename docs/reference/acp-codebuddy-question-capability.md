# ACP CodeBuddy 提问能力实测与设计决策

> 状态：2026-12-15 实测记录。
> 结论先行：CodeBuddy 在 ACP 模式下不会通过标准的 `elicitation/create` 向用户提问；Workbench 侧 elicitation 全链路是通的，问题不在我们这边。最终方案是通过内置 MCP 注入 `ask_user` 工具，让 Agent 以工具调用的方式向用户提问。

---

## 1. 问题现象

应用内 ACP 模式的 CodeBuddy 会话里，Agent 报告"系统提示声称可用 AskUserQuestion，但工具搜索找不到、调用不可用"：

1. 系统提示写有 "You have access to the AskUserQuestion tool"。
2. `ToolSearch` 按名搜索无结果，只返回 Workflow / TeamCreate 等无关工具。
3. `ToolSearch(tool_names=["AskUserQuestion"])` 返回"Found 1 tool(s)"却附带 Workflow 的文档（结果错位）。
4. `DeferExecuteTool("AskUserQuestion")` 报 "Tool not available in the current environment"。

注意：第 2–4 步是 Agent 侧"用 deferred 工具机制找 active tool"的误用——AskUserQuestion 在 CodeBuddy Code CLI 里是内置 active tool，不在 deferred 注册表。但真正的问题是：**ACP 模式下这个工具根本没被挂进会话**，导致 Agent 无从提问。

## 2. 实测方法

由于应用通信面板的 `AcpLogStore` 是内存环形缓冲、无落盘，直接用 `codebuddy --acp`（v2.191.3）跑 stdio JSON-RPC 握手，抓取原始帧。等价于通信面板看到的内容。

### 帧 1 · initialize 请求（Workbench → CodeBuddy）

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
  "protocolVersion":1,
  "clientCapabilities":{
    "fs":{"readTextFile":true,"writeTextFile":true},
    "terminal":true,"mcp":true,"elicitation":{}
  }
}}
```

Workbench 如实声明了支持 elicitation。这一步正确。

### 帧 2 · initialize 响应（CodeBuddy → Workbench）的 agentCapabilities

```json
{
  "promptCapabilities":{"image":true,"embeddedContext":true},
  "mcpCapabilities":{"http":true,"sse":true},
  "loadSession":true,
  "delegateToolsSupport":true,"mainAgentSupport":false,"multitaskSupport":true,
  "toolModeSupport":false,"codeModeSupport":false,"metaPromptSupport":true,
  "_meta":{"codebuddy.ai":{"requestChangesDiff":true}}
}
```

**没有 `elicitation`、没有 `question`。** 按 `mapAcpCapabilities`，CodeBuddy 的 `interactions.elicitation=false`、`question=false`。

### 帧 3 · 强制提问的 prompt → 结果

```
prompt: "Please ask me a question using your question/AskUser tool: do I prefer red or blue? You must ask me rather than deciding yourself."
→ session/prompt 响应：stopReason = end_turn（SUCCESS）
→ Agent → Client 请求方法：[]  （空的）
→ elicitation/create 出现：false
```

即便明确要求它提问，CodeBuddy 也没发出任何提问请求——问题被它自己消化了。

## 3. 根因定性

- **不是 Workbench 的 bug**：elicitation 全链路（声明 `buildAcpClientCapabilities` → 请求处理 `handleElicitation` → UI 卡 `AgentRuntimeSessionCards` → 回答回传 `respondElicitation` IPC）在代码层面完整，且已随 Qoder CN / CodeBuddy 实机验证。
- **不是 ToolSearch 错位导致的功能缺失**：那只是 Agent 侧工具发现机制误用（active tool vs deferred tool）。
- **根因在 CodeBuddy 二进制**：ACP 模式下它没有把 AskUserQuestion / 提问接到 `elicitation/create` 通道上。系统提示里"You have access to AskUserQuestion"是 CLI 原始提示，与它在 ACP 模式下的实际工具集不一致——这是 CodeBuddy 侧的不一致，不在本仓库。

因此：换用官方 `@agent-client-protocol/sdk` 也解决不了——SDK 只规范客户端一侧，改变不了对端行为。这也再次印证 D10（不引入 ACP SDK）的决定。

## 4. 方案：经 MCP 注入 ask_user

Workbench 已有验证过的注入机制 `browserMcpServersFor`：给声明了 `mcpCapabilities.http` 的 ACP 会话，注入一个带会话 token 的 loopback HTTP MCP server，CodeBuddy 通过 MCP 调用其中的工具（browser_* 已走通）。

复用这条链路，在 MCP server 里增加 `ask_user` 工具：

```
CodeBuddy 调用 ask_user(questions)
  → MCP server 按 token 定位会话 sessionRef
  → 经统一审批通道发 kind='question' 审批（approvalService.request）
  → AgentWorkspacePage 按 sessionRef 匹配会话，渲染 AgentQuestionPanel（一题一题）
  → 阻塞等用户逐题作答 + 补充
  → 把答案格式化成文本作为 MCP tool result 返回 CodeBuddy
```

要点：
- 复用 native agent 同款的 `kind='question'` 审批通道与 `AgentQuestionPanel`（一题一题、进度、多选、补充说明），不是 elicitation 表单卡——后者是把多题挤成一张表的降级 UI，不采用。
- 不新增 IPC：审批通道与 UI 都已存在；只在 service 的 approvals 上补一个 question 回调。
- `ask_user` 不受浏览器功能开关约束：tools/list 动态过滤，browser 禁用时只暴露 ask_user。
- MCP token 在 `session/new` 前用 pending key 发放，建会话后由 `rebindBrowserMcpEntry` 把会话 ref 填入 holder，ask_user 调用时读取；审批请求带 `context.sessionRef`，卡片只出现在发起提问的会话。
- 每题 2–6 个选项、最多 5 题，与 native agent 的 ask_user 工具参数一致，直接复用 `ApprovalQuestion` 类型。

### 改动落点

- `browser-mcp/protocol.ts`：ask_user 工具 spec + tools/list / tools/call 分发 + browser 开关过滤。
- `browser-mcp/server.ts`：context 携带 sessionRef 解析回调；issue 不再因 browser 开关返回 null。
- `browser-mcp/ask-user.ts`：questions 解析 + 审批答案格式化纯转换（可单测）。
- `agent-runtime-service.ts`：`askUserViaMcp` 经 approvals.question 投递 + 格式化；sessionRef holder 随 rebind 更新。
- `app-services.ts`：callTool 分流 ask_user → service；approvals.question 接 approvalService（kind='question'，带 sessionRef）。

## 5. 局限

- 这依赖 CodeBuddy 在 ACP 模式下会调用注入的 MCP 工具。已实测 CodeBuddy 会把 ask_user 当作 deferred 工具经 ToolSearch + DeferExecuteTool 调用，链路打通；后续由它决定何时提问。
- 一题一题的卡片复用 native 的 `kind='question'` 审批，支持多选与补充说明，与 native agent 体验一致。
- 审批请求带挂起期限（`approvalExpiresAt`）；用户长期不回答时按审批到期收尾。会话取消 / 断线走 `discardSessionApprovals` 清理。

## 6. 参考

- `docs/reference/agent-runtime-architecture.md` §4.2（能力快照）、§8.1（Host Services）、§16（修订记录）
- `docs/todo/28-agent-runtime-host-services-gaps.md` D10（不引入 ACP SDK）
- `src/core/electron/main/agent-runtime/browser-mcp/`（MCP server + 协议层）
- `src/core/electron/main/agent-runtime/agent-runtime-service.ts`（askUserViaMcp / browserMcpServersFor / rebindBrowserMcpEntry）
- `src/core/shared/approval/types.ts`（`ApprovalQuestion` / `ApprovalDecision`）
- `src/core/renderer/pages/agent/AgentQuestionPanel.tsx` 与 `AgentWorkspacePage.tsx`（一题一题的提问卡，按 `context.sessionRef` 匹配会话）

## 7. 修订记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-15 | 初版：记录 ACP CodeBuddy 提问能力实测帧、根因定性（上游限制，非 Workbench bug）、MCP ask_user 方案与局限。 |
| 2026-12-15 | 提问卡改为复用 native 的 `kind='question'` 审批通道与 `AgentQuestionPanel`（一题一题），不再用 elicitation 表单卡；实测 CodeBuddy 已能经 MCP 调用 ask_user。 |
