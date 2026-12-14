# Orca 终端实现调研 & 本项目终端显示攻关索引

> 探索日期：2026-12-13 / 14。目的：为「终端里 Agent TUI 显示」攻关提供可复用的源码索引——
> 记录 Orca 官方项目（`stablyai/orca`）的做法、本项目终端链路、已落地的改动、以及移动端 Agent 可视化可行性判断。
> 所有结论带 `file:line`，引用行号对应本次攻关后的工作树。本文档是索引/参考，不是操作手册。

## 0. 快速导航

| 想查什么 | 去哪节 |
| --- | --- |
| Orca 怎么让 Agent TUI 不降级渲染 | §1 |
| Orca 源码怎么拿到、关键文件在哪 | §2 |
| 本项目终端输出/输入/尺寸链路 | §3 |
| xterm 6.0.0 内置能力 vs 缺口（别重复造轮子） | §4 |
| 本次已落地的终端显示改动（含踩坑） | §5 |
| 移动端查看 CLI Agent：做成可视化是否好做 | §6 |

---

## 1. Orca 的核心做法（对照基准）

Orca 让复杂 Agent TUI（Claude Code / CodeBuddy Code / opencode 等）在终端里正确渲染，靠四层：

### 1.1 PTY 环境能力声明（最关键，决定 Agent 是否降级）

Orca spawn PTY 时注入（`src/main/daemon/pty-subprocess/spawn-environment.ts:183-186`）：

```
TERM=xterm-256color
COLORTERM=truecolor
TERM_PROGRAM=Orca
TERM_PROGRAM_VERSION=<app version>
FORCE_HYPERLINK=1
```

- Agent 读取 `TERM`/`COLORTERM` 判断终端支持多少颜色。声明 `xterm-color` → 只承诺 16 色 → Agent 主动降级。
- `FORCE_HYPERLINK=1` 让 `supports-hyperlinks` 之类的库别因终端名不认识而关掉 OSC 8。
- node-pty 的 `name` 参数与 `env.TERM` 是两回事：**POSIX 上 `name` 优先且会写回 `env.TERM`**（`node-pty/src/unixTerminal.ts:72-73`），所以两者必须同值，否则 env 注入被覆盖。

### 1.2 字体回退链

`src/shared/styles/monospace-font-family.ts`：
- `FALLBACK_FONTS`：SF Mono → Menlo → Monaco → Cascadia Mono → Consolas → DejaVu Sans Mono → Liberation Mono → 内置 Nerd Font → monospace。
- xterm 没有"字体回退链"独立 API，回退靠单一 `fontFamily` 字符串（CSS 字体栈）完成。
- 内置 Nerd Font（`Orca Nerd Font Symbols`，woff2）覆盖 PUA（U+E000–U+F8FF）的 Powerline/OMP 图标；字体加载完成后重建 WebGL atlas（`terminal-symbols-font.ts`）。

### 1.3 Unicode 宽度

- 用 `@xterm/addon-unicode11`（Orca 版本 `0.10.0-beta.334`，配 xterm 6.1 beta）。
- 自定义 provider（`terminal-unicode-provider.ts:39-53`）：让 ZWJ emoji 按**单个宽字形**计数，避免 CLI 按 1 wide glyph 预算、provider 却推进两格。
- CJK preedit 宽度用 `wcwidth` + canvas 实测修正（xterm 补丁 `@xterm__xterm@6.1.0-beta.340.src.patch:1815`）——仅输入法相关。

### 1.4 终端能力应答（query responder）

Orca 大量代码用于应答 Agent 的能力探测，核心在 `src/renderer/src/components/terminal-pane/emulation/terminal-capability-replies.ts:218-306`，用 xterm 的 `parser.registerCsiHandler` / `registerOscHandler` 挂载：
- DA1 (`CSI c`) → `ESC[?1;2c`（带 Sixel 时加属性码 4）
- `CSI 14t/16t` → 像素尺寸
- `CSI ? 996n` → 明暗主题报告
- OSC 10/11 → 前景/背景色（取 `terminal.options.theme`）
- OSC 7501 → 程序状态

外层还有字节流预扫描器（`terminal-reply-query-scan.ts`）处理分片、回放抑制、多 pane owner 仲裁（`headless-terminal-query-reply-policy.ts`）。**这些复杂度源于 Orca 的多 pane / headless 双终端 / 快照回放场景，本项目单 pane 不需要照搬。**

### 1.5 移动端（重要发现）

Orca 移动端有一整套 `mobile/src/terminal/document/` 体系：`terminal-init.ts` / `write-queue.ts` / `query-reply.ts` / `viewport/cell-geometry.ts` / `fit-scale.ts` / `reflow.ts`，加上 `surface-input/` 下大量触摸/键盘编码文件（direction-pad、key-rail、sticky-modifiers 等），并内置 GeistMono / JetBrainsMono / Nerd Font 字体。是"移动端真终端"，工程量大。

---

## 2. Orca 源码获取方式（GitHub 直连不通时）

- `git clone https://github.com/stablyai/orca.git` 在此环境 **Connection reset**；GitHub API（`api.github.com/.../git/trees`）**限流**。
- 可用方式：`gh api`（已登录 `yyc-labs`，有 repo scope）或 codeload zip：
  ```
  curl -sL -o orca.zip https://codeload.github.com/stablyai/orca/zip/refs/heads/main
  ```
  zip 约 125MB，解压后根目录 `orca-main/`。
- 探索时源码放在 `/tmp/orca-src/orca-main`（Windows：`C:/Users/yyc20/AppData/Local/Temp/orca-src/orca-main`）——临时目录，重启可能丢失，需重新下载。

**Orca 关键文件索引**（相对 `orca-main/`）：

| 文件 | 职责 |
| --- | --- |
| `src/main/daemon/pty-subprocess/spawn-environment.ts:183` | PTY 环境能力声明（§1.1） |
| `src/main/providers/local-pty/local-pty-spawn-environment.ts:65` | 本地 PTY 同一套声明 |
| `src/shared/styles/monospace-font-family.ts` | 字体回退链 |
| `src/shared/styles/font-family-list.ts` | 拼 fontFamily 字符串 |
| `src/shared/terminal/appearance/terminal-fonts.ts` | 字重规范化 |
| `src/shared/settings/default-global-settings.ts:92` | **终端行高默认 1** |
| `src/renderer/src/lib/pane-manager/terminal-rendering/` | 渲染层：WebGL atlas / 颜色状态 / complex script / 符号字体监听 |
| `src/renderer/src/components/terminal-pane/emulation/terminal-capability-replies.ts` | 能力应答 handler |
| `config/patches/xterm-src/` | Orca 对 xterm 6.1 beta 的源码补丁（IME composition、RenderDebouncer、serialize 宽字符裁剪等） |
| `mobile/src/terminal/document/` | 移动端真终端体系（§1.5） |

---

## 3. 本项目终端链路（renderer → preload → main）

详见 `docs/development/terminal/SUMMARY.md`（Ctrl+J 面板全流程），这里只列与"Agent TUI 显示"相关的点：

| 环节 | 文件:行 | 说明 |
| --- | --- | --- |
| xterm 实例化 | `src/core/renderer/components/Terminal.tsx:101-123` | 唯一 `new XTerm`，字体/行高/主题在此配置 |
| 输出写入 | `Terminal.tsx:301-312` | `onProcessOutput` → rAF 合帧 → `term.write` |
| 输入回写 | `Terminal.tsx:155-157` | `term.onData` → `sendInput` → IPC → `pty.write` |
| 终端能力应答回写 | `Terminal.tsx:161-163` | `installTerminalCapabilityReplies` 复用同一 `sendInput` 通道 |
| PTY spawn | `src/core/electron/main/runner.ts:546`(host-native)/`:569`(tmux)/`:602`(wsl-pty/direct-pty)/`:669`(spawn 兜底) | 四条后端路径 |
| 环境注入 | `runner.ts:529-541` `wslEnvPrefix` + 各 spawn 的 `env: buildTerminalEnv(...)` | §5.1 |
| 进程 key | `src/core/shared/terminals.ts` | `<projectId>` / `::toolbox` / `::run::` / `::script::` / `::float::` |
| 字体规格单一事实源 | `src/core/renderer/lib/terminalViewportSize.ts:24-31` | canvas 度量与 FitAddon 同源 |
| 视口尺寸预测 | `terminalViewportSize.ts:120-135` | `predictCurrentPanelViewport` |
| 选区右键菜单排除终端 | `src/core/renderer/lib/textInputContextMenu.ts:19` | `.xterm` 在排除列表，全局复制菜单跳过终端 |

---

## 4. xterm 6.0.0 内置能力 vs 缺口（别重复造轮子）

**从 `node_modules/@xterm/xterm/lib/xterm.js` 源码核实**（不是猜测）：

- **已内置**：OSC 4/10/11/**12** 颜色查询应答、DA1 (`ESC[?1;2c`)、DA2、DECRQM、DSR/CPR、14t/16t、box-drawing 字形绘制（`isBoxOrBlockGlyph` 用背景色画线）。
  - OSC 12 确认存在：`registerOscHandler(12, new OscHandler(e => this.setOrReportCursorColor(e)))`，色值取 `themeService.colors.cursor`，随 `options.theme` 实时更新。
  - 内置应答经 `triggerDataEvent` → `onData` → `sendInput` 自动回写 PTY（本项目链路已通）。
- **缺口**：
  - XTVERSION（`CSI > q`）：xterm 源码 0 命中 → 本次补了（§5.3）。
  - DCS `+q` terminfo / XTVERSION 之外的私有查询：未内置。
  - Unicode 宽度默认走 Unicode 6 表 → 本次加 Unicode11 addon（§5.2）。
- **结论**：想让 Agent 不降级，主要靠 §1.1 的环境声明 + 确认 onData 回写链路，不是自己写一堆 responder。

---

## 5. 本次已落地的终端显示改动（2026-12-13/14）

### 5.1 PTY 环境声明

- 新增 `src/core/shared/terminalCapabilities.ts`：
  - `TERMINAL_TERM_NAME='xterm-256color'`、`TERM_PROGRAM_NAME=APP_DISPLAY_NAME`（复用 `shared/appName.ts`，不重复硬编码品牌名）、`TERM_VERSION='1.0.1'`（与 package.json 同步）。
  - `buildTerminalEnv(base)`：终端变量强制覆盖 base。
  - `buildTerminalEnvPrefix(env)`：WSL 侧 export 链，单引号按 shell 规则转义。
- `runner.ts`：4 处 `name` 从 `xterm-color` → `TERMINAL_TERM_NAME`（`:555/:585/:613/:620`）；3 处 `env` 包 `buildTerminalEnv`；`wslEnvPrefix()`（`:529-541`）删掉 `if (!env) return ''` 早退（否则 wslEnv 为 undefined 时终端变量全丢），并把终端 export 追加到末尾（位置即优先级）。

### 5.2 字体 & 行高

- `src/core/renderer/lib/fonts.ts:19` 新增 `TERMINAL_FONT_STACK`（**不动** `MONO_FONT_STACK`/`--font-mono`，它们被约 30 处共用）：
  ```
  Consolas, 'Courier New', 'Noto Sans Mono CJK SC', 'Sarasa Mono SC', 'Microsoft YaHei', monospace
  ```
  首选保持 Consolas → `measureText('W')` 不漂移。
- `Terminal.tsx:132-138` 加载 `@xterm/addon-unicode11@0.9.0`（与 xterm 6.0.0 同批发布；`0.10.0-beta.334` 的 peer 是 xterm 6.1 beta，**不兼容**），设 `term.unicode.activeVersion='11'`，try/catch 降级。
- **行高** `terminalViewportSize.ts:30` 从 `1.45` → `1`（Orca 默认也是 1）：
  - 行高 >1 会把字符单元格纵向撑高，行块间出现空隙，ASCII art 被拉散；不是 padding/margin，DevTools 看不到。
  - 联动：兜底 `TERMINAL_CELL_SIZE_FALLBACK`（`:59`）高 21→15，测试 `terminalViewportSize.test.mjs` 的 CELL 与 4 处 rows 断言同步。

### 5.3 XTVERSION 应答（含踩坑）

- 新增 `src/core/renderer/lib/terminalCapabilityReplies.ts`：
  - `buildXtversionReply()` → `ESC P > | Workbench 1.0.1 ESC \`（DCS）
  - `installTerminalCapabilityReplies()` → `term.parser.registerCsiHandler({ prefix: '>', final: 'q' })`
- **踩坑（已修）**：最初误用 `registerDcsHandler({ intermediates: '>', final: 'q' })`，运行时抛 `intermediate must be in range 0x20 .. 0x2f` 导致 Terminal 组件崩溃。原因：XTVERSION **查询**是 `CSI > q`（`>`=0x3e 属 prefix 0x3c..0x3f），不是 DCS；应答才是 DCS。
  - 单测用 fake parser 测不出此错（fake 不校验 identifier）；已补**真实 xterm Terminal 实例**的集成测试（`test/renderer/terminalCapabilityReplies.test.mjs`）防回归。

### 5.4 右键粘贴

- `Terminal.tsx:117` `rightClickSelectsWord: false`（否则 xterm 抢右键选词）。
- `Terminal.tsx:235-248` 容器 `contextmenu` → `preventDefault` → `navigator.clipboard.readText()` → `term.paste(text)`（bracketed paste 语义）→ focus；cleanup 移除监听（`:304`）。
- `.xterm` 已在全局选区菜单排除列表，不与"选中文字右键复制"冲突；复制仍走 Ctrl+Shift+C。

### 5.5 测试 & 验证基线

| 测试文件 | 覆盖 |
| --- | --- |
| `test/shared/terminalCapabilities.test.mjs` | env 构造、单引号转义、常量 |
| `test/electron/runner-windows-start.test.mjs` | 4 项 env 断言、POSIX name 覆盖 TERM、wslEnvPrefix 注入与优先级 |
| `test/renderer/terminalViewportSize.test.mjs` | 字体栈独立、行高 1、CELL 与 rows |
| `test/renderer/terminalCapabilityReplies.test.mjs` | 应答串精确格式、真实 xterm 注册不抛错 |

- 验证：`npm run typecheck`、`npm run check:style`、相关 27 项测试全绿。
- 全量 `npm test` 基线：2207 pass / 2 fail——失败是 `test/application/resolve-project-root.test.mjs` 的环境依赖用例（HOME 目录状态），与终端改动零交集，单独跑同样失败，属基线既有。
- 本环境 Edit 工具曾出现假成功不落盘；每次改完用 `Grep` 核对源文件，Biome 只格式化本次改动文件。

---

## 6. 移动端查看 CLI Agent：做成可视化是否好做

**结论：好做（比"移动端真终端"好一个量级）。** 两端基础都在，缺的是把终端 Agent 接进现有体系。

### 6.1 移动端已有的可视化载体

| 文件 | 职责 |
| --- | --- |
| `mobile/src/pages/ChatPage.tsx` | 会话页：消息流、工具卡片、审批、计划、队列、模型切换、输入框 |
| `mobile/src/pages/SessionsPage.tsx` | 会话列表：运行卡片（状态/耗时/花费/待审批/排队） |
| `mobile/src/pages/ApprovalsPage.tsx` | 审批页 |
| `mobile/src/components/Conversation.tsx` | 消息流渲染 |
| `mobile/src/components/AgentPlan.tsx` | 计划 chip / sheet |
| `mobile/src/state/appStore.ts` | `messagesByThread` / `approvalsByThread` 等数据契约 |
| `packages/agent-ui/src/` | 共享组件：`AgentToolCard` / `AgentReasoning` / `AgentStatusIndicator` / `AgentTurnSegment` 等 |
| `mobile/src/services/local-storeremote-client/` | 手机 ↔ 桌面数据通道 |

### 6.2 桌面端已有的结构化能力

- `src/core/electron/main/transcript/`：`transcriptFileScanner` / `transcriptFilesWatcher` / `transcriptRepository` / `transcriptService` / `transcriptShareService`。
- `src/core/electron/main/hooks/`：`agent-hook-gateway` / `local-agent-lifecycle` / `transcript-import-skill` / `desktop-notifier` / `feishu-notifier`。
- CLI Agent 活动可通过 Hook 事件 + Transcript 变成结构化数据——不需要解析 PTY 字节流。

### 6.3 可行性判断与边界

- **只读可视化**（看 Agent 做了什么、工具调用、审批、输出摘要）：复用 `ChatPage`/`agent-ui`，把终端 Agent 映射成同构 thread/message，主要工作在桌面端数据接入，移动端 UI 基本不改。投入中等偏小。
- **反向操作**（手机发消息/审批给终端 Agent）：审批可复用 `ApprovalsPage`；发消息要打通 手机→桌面→终端 输入链路，多一层。
- **移动端真终端**：对应 Orca §1.5 那套（xterm + 字体 + cell 度量 + 触摸输入），工程量大，不建议先做。

---

## 7. 复用清单（下次直接查这里）

1. 想让某个 TUI Agent 在终端里颜色正常 → 查 §1.1 + §5.1，先确认 env 声明与 name 同值，再验证 onData 回写。
2. 遇到 `intermediate must be in range` → 查 §5.3，CSI 用 `prefix`，DCS 才用 `intermediates`；用真实 xterm 实例测。
3. 行块之间有空隙 → 查 §5.2，行高倍率 >1 的锅，联动 4 处。
4. 想给终端加右键/菜单交互 → 查 §5.4，注意 `.xterm` 已在全局选区菜单排除列表。
5. 想做移动端 Agent 可视化 → 查 §6，先做只读、复用会话页，别碰 xterm。
6. 要重新扒 Orca → 查 §2 的下载方式与关键文件表。

---

## 8. 各家 CLI Agent transcript 目录与格式（统一化探索，2026-12-14）

实施计划 `docs/development/plans/2026-12-14-cli-agent-transcript-mobile-plan.md` 的数据源探索结果。**全部来自本机实际文件抽样**，是归一化 parser 的对照基准。

### 8.1 目录与格式对照表

| Agent | transcript 根目录 | 文件命名 | 顶层 `type` | 角色字段 | 正文块 | 会话 id 字段 | cwd 字段 | 时间字段 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | `~/.claude/projects/<编码cwd>/` | `<uuid>.jsonl` | `user` / `assistant` | `message.role` | `message.content`=string 或 `[{type:text\|thinking\|tool_use\|tool_result}]` | `sessionId` | 顶层 `cwd` | `timestamp`（ISO 字符串） |
| CodeBuddy Code | `~/.codebuddy/projects/<编码cwd>/` | `<id>.jsonl` | `message` | 顶层 `role`=`user\|assistant` | `content`=`[{type:input_text\|output_text}]` | `sessionId` | 顶层 `cwd` | `timestamp`（**毫秒整数**） |
| Codex | `~/.codex/sessions/YYYY/MM/DD/` | `rollout-<ts>-<uuid>.jsonl` | `session_meta` / `response_item` / `event_msg` | `payload.role` | `payload.content`=`[{type:input_text\|output_text}]` | `payload.session_id` | `payload.cwd` | 顶层 `timestamp`（ISO） |

### 8.2 关键差异与解析陷阱

- **顶层 `type` 必须严格匹配**：grep `"type":"string"`/`"object"` 等是 `message.content[]` 内部或 schema 字段被误抓，**不是顶层记录类型**。解析只认每行的顶层 `type`。
- **角色位置不同**：Claude 在 `message.role`；CodeBuddy 在顶层 `role`；Codex 在 `payload.role`（且只有 `response_item.payload.type==='message'` 才算对话）。
- **正文块类型不同**：Claude 用 `text`/`thinking`/`tool_use`/`tool_result`；CodeBuddy/Codex 用 `input_text`/`output_text`（CodeBuddy 的 `tool_result` 需再抽样确认）。统一化为 `{kind: text|thinking|tool_use|tool_result, text}`。
- **时间格式不同**：Claude/Codex 是 ISO 字符串，CodeBuddy 是毫秒整数 → 统一 `Date.parse` / `Number` 后归一到毫秒。
- **正文形态不同**：Claude `content` 可能是纯字符串（直接当 text），另两家恒为数组。
- **非对话 type 一律跳过**：`queue-operation`/`attachment`/`last-prompt`/`system`/`summary`/`file-history-snapshot`/`api-request*`/`session_meta`/`event_msg`/`turn_aborted` 等 bookkeeping 行。
- **Codex 归属在 payload 里**：`session_id`/`cwd` 不在顶层，要从 `payload` 取；`session_meta.payload` 才有 cwd，对话行的 `response_item.payload` 可能不带 cwd——需把会话级 cwd 缓存后回填到该文件的所有消息。

### 8.3 统一化方向（给 parser）

统一 message 结构（对齐 `packages/agent-ui`）：
```
{ id, role: 'user'|'assistant', timestampMs, blocks: [{ kind, text, toolName?, toolUseId? }], sessionId, projectId? }
```
- 每个 Agent 一个 adapter：`parseClaudeLine` / `parseCodeBuddyLine` / `parseCodexLine`，各自把顶层类型+角色+块映射到统一结构，非对话行返回 null。
- `projectId` 由 `cwd` 经 `findTranscriptImportProject`（`transcriptPathMatch.ts:10`）反查，查不到归"未知项目"。
- 会话 id 以**文件内容里的值**为准（Claude/CodeBuddy 顶层、Codex payload），Hook 的 sessionId 仅作兜底键（计划 §风险 6）。
