# IDE Electron Agent 协作规则

本文件用于约束 AI Agent 在本仓库中的改动方式。目标是：尊重当前架构边界、避免跨层乱改、保持 Windows/WSL 行为一致，并延续现有 Apple-like 视觉体系。
默认在完成需求修改后不要执行 build；该项目 build 性能开销较大，只有用户明确需要打包，在执行。
## 0. 优先级与适用范围

- 本规则适用于仓库内所有代码、文档、脚本和配置改动。
- 若与系统指令、用户当次明确要求冲突，以更高优先级指令为准。
- 若与 `CLAUDE.md`、`.claude/rules/`、`.codex/` 中的规则冲突，先遵守更具体、更接近目标文件的规则。
- 修改前先识别改动属于 UI、renderer 状态、IPC、主进程能力、运行环境、脚本还是文档，不要先动手再补架构理由。

## 1. 当前架构地图

### 1.1 Electron 与共享层（高风险）

- `src/core/electron/main/index.ts`：应用启动和生命周期编排入口，只保留装配职责。
- `src/core/electron/main/ipc/`：IPC 注册层；`registerIpcHandlers.ts` 只做总入口，具体 handler 按 domain 拆分。
- `src/core/electron/main/<domain>/`：主进程能力实现，现有 domain 包括 `ai-commit`、`ai-environment`、`code-snapshot`、`git`、`hooks`、`learning`、`project-file`、`runtime`、`shell`、`transcript`、`window`。
- `src/core/electron/main/runner.ts`、`wsl-bridge.ts`、`tmux-manager.ts`：进程执行、WSL、tmux 等底层运行能力，改动前必须确认 Windows/WSL 影响。
- `src/core/electron/preload/`：contextBridge 暴露层；`index.ts` 负责组装，`invokeApi.*.ts` 和 `subscriptions.ts` 承接具体 API。
- `src/core/shared/`：跨 main/preload/renderer 的类型、规则、runtime profile、Codex scope 等共享模型。

### 1.2 Renderer 应用层（中高风险）

- `src/core/renderer/App.tsx`：应用壳层与路由编排入口，不应重新堆回全局监听器或大段页面 UI。
- `src/core/renderer/app/`：全局 effect、窗口标题栏、路由辅助等应用级模块。
- `src/core/renderer/stores/`：Zustand 单一状态入口；新全局状态优先新增或扩展 `appStore.<feature>Slice.ts`。
- `src/core/renderer/runtime/`：renderer 侧 Runtime 编排，不承接主进程执行细节。
- `src/core/renderer/pages/<feature>/`：页面 domain 模块。入口页负责跨区域编排，复杂 UI、hook、helper 应下沉到同目录。

### 1.3 Renderer 复用层（中低风险）

- `src/core/renderer/components/`：跨页面复用组件；`src/core/renderer/components/ui/` 中包含已封装的 Electron UI 组件，应优先复用。
- `src/core/renderer/hooks/`：跨页面复用 hook；页面私有 hook 优先放回对应 `pages/<feature>/`。
- `src/core/renderer/lib/`：纯函数、展示转换、轻量工具，不持有全局状态。
- `src/core/renderer/i18n/`：用户可见文案入口；新增文案必须接入 messages，不要在页面里散落硬编码文本。
- `src/core/renderer/styles/`：全局 token、页面样式分片和主题规则。
- `src/core/renderer/types/`、`public/`：renderer 专用类型和静态资产。

### 1.4 文档、脚本与产物层（低到中风险）

- `docs/`：计划、架构说明、流程约束。行为或架构规则变化时必须同步。
- `script/`：自动化脚本。修改时说明输入、输出、失败行为和回滚方式。
- `test/`：Node test 测试。新增复杂纯逻辑优先补测试。
- `logs/`、`build/`、`out/`、`release/`、临时目录：通常不作为手工功能改动入口。

### 1.5 本地排查工具（资源 / 浏览器）

- **主进程内存诊断**：无 UI 面板，入口为 preload API `window.electronAPI.getMemoryDiagnostics({ forceGc?: boolean })`（IPC `diagnostics:memory-get`，主进程 `src/core/electron/main/diagnostics/memory-diagnostics.ts`）。返回 `process.memoryUsage()`、`v8.getHeapStatistics()` / `v8.getHeapSpaceStatistics()`（`main.*`）与 `app.getAppMetrics()` 的结构化副本（`appMetrics`）；传 `{ forceGc: true }` 时先触发两次 GC，`main.memoryUsage.heapUsed` 接近 live heap，`main.heapStatistics` 的 `used_heap_size` / `total_heap_size` / `heap_size_limit` 用于区分真实数据与 V8 高水位，`appMetrics` 看各进程 `privateBytes` / `workingSetSize`。查看方式：在 Workbench 窗口 DevTools 控制台或 CDP 选中 `http://localhost:24681/` 页面 target 执行该调用；主进程/preload 改动需重启 dev 实例后才可见。
- **仓库内 UI 测试脚本（优先）**：需要检查/操作运行中的 Workbench 界面时用 `node script/ui-test.mjs`（或 `npm run ui:test -- <命令>`），直连应用自身 loopback CDP：端口自动读取 `<userData>/DevToolsActivePort`（Windows 一般为 `%APPDATA%\workbench\DevToolsActivePort`），也支持 `--port` / `WORKBENCH_CDP_PORT`；只连接已运行实例，不启动任何新浏览器，也不依赖个人 MCP 配置。支持 `pages`、`screenshot [out]`、`eval "<js>"`、`click/fill/text/hover <selector>`、`type/press/wait`，`--url <子串>` 选页面、`--timeout <ms>` 控超时，`--help` 看完整用法。前置条件：Workbench 已运行（`npm run dev` 或安装版）且内置 Agent 浏览器开关开启（默认开启；`index.ts` 以 `remote-debugging-port=0` 开随机端口并写入 DevToolsActivePort）。脚本使用 `playwright-core` 的 `connectOverCDP(..., { noDefaults: true })`，不会改写应用的下载行为。
- **Chrome DevTools MCP（个人环境可选）**：不要依赖或特化个人 MCP 配置来做项目排查；未配置 `--browserUrl` / `--autoConnect` 时首次调用任意浏览器工具都会自动启动 Chrome，**不要为只读排查 UI 随手调用 `list_pages` 等工具**，改用上面的仓库内脚本或用户截图 / computer-use。确需调试外部 Chrome 页面时再在个人配置里连接已有实例；官方仅支持 Google Chrome / Chrome for Testing（stable 或更新），其他 Chromium 不保证；MCP 客户端能读取/修改浏览器内任何数据，涉及敏感页面时谨慎。
- **临时日志法（时序 / 竞态 / 跨进程问题的首选）**：遇到「偶发、只在特定时序出现、录屏抓不到、人眼可见」这类问题（窗口层级抢占、视图闪烁、焦点被抢、显示延迟等），**优先埋点实测，不要连续猜**。做法：在跨进程链路（renderer → preload IPC → main handler → service/host）的关键节点加带时间戳的日志，`Date.now()` + 自增序号 + 事件名 + 结构化数据；写到系统临时目录的固定文件（`path.join(os.tmpdir(), '<feature>-diag.log')`，append 模式），便于 agent 直接读文件分析、不依赖用户肉眼读终端。必须先清空旧日志再复现；请用户按**精确复现路径**操作（冷启动 / 是否点击 / 快捷键顺序都要写清楚），复现后读日志按时间差定位，必要时包裹关键方法（如 `win.focus` / `win.show`）打印 `new Error().stack` 抓调用方，一次锁定真因。**这些日志是临时的**：定位并修复后必须删除诊断模块文件与所有调用点，`grep` 确认无残留，再交付（见 §6）。主进程改动需重启 dev 实例日志才生效，埋点后同步告知用户重启。

## 2. 改动落点规则

### 2.1 UI 与页面改动

- 纯视觉或交互微调：优先改 `pages/<feature>/`、`components/`、`styles/`，不要碰 `main/preload/shared`。
- `src/core/renderer/components/ui/` 中凡是涉及 Electron 能力或交互的 UI，必须使用项目封装的组件，不得直接使用系统原生控件或 Electron 原生实现；如果没有现成封装，应先补充统一封装。
- 页面入口文件只保留页面级状态选择、跨区域 handler 和区域装配；大段 JSX 下沉到同目录组件。
- 页面私有 helper/hook 放在对应页面目录；跨页面复用后再提升到 `hooks/` 或 `lib/`。
- 新页面走 `src/core/renderer/pages/<feature>/`，并在路由入口集中接入。

### 2.2 状态与数据流改动

- 全局状态以 `appStore` 为权威来源，禁止在多个页面重复维护同类状态。
- 新状态切片使用 `src/core/renderer/stores/appStore.<feature>Slice.ts`，类型同步进 `appStore.types.ts`。
- 页面局部 UI 状态可留在页面或 hook 内；跨页面、需持久化、需响应 IPC 的状态应进入 store。
- store action 可以调用 preload API，但不应直接依赖主进程实现细节。

### 2.3 IPC 与主进程能力改动

- 涉及系统能力、文件系统、进程、Git、Runtime、AI Commit、Transcript、Learning 等能力时，按链路修改：
  `shared types/constants -> main domain service -> main/ipc/register<X>IpcHandlers.ts -> preload/invokeApi.<domain>.ts -> renderer store/hook/page`。
- `registerIpcHandlers.ts` 只做装配，不直接新增具体业务 handler。
- `preload/index.ts` 只做 contextBridge 组装，不直接写业务逻辑。
- 事件订阅优先放 `preload/subscriptions.ts`；避免在多个文件重复写订阅扇出逻辑。
- IPC 参数、返回类型、错误语义必须在 shared/preload/renderer 三侧保持一致。

### 2.4 Runtime、AI 环境与进程执行

- 普通项目运行遵循项目环境：Windows 项目路径使用 Windows native，WSL/Ubuntu 项目路径使用 WSL。
- 涉及运行环境时必须显式评估 `useWsl`，禁止依赖“默认后端猜测”。
- 启动/后台自动行为（批扫、回填、孤儿清理、定时刷新等）遍历项目路径并做 fs/git 访问前，必须经 `src/core/electron/main/wsl-background-access.ts` 的 `isBackgroundAccessAllowed` 判断：休眠 WSL 的 `\\wsl.localhost` UNC 路径一碰就会冷启动发行版。用户主动打开项目/会话属于前台意图，不受此闸限制。
- AI Runtime / AI Commit 的环境选择优先走 `ai-environment`、`runtime`、`runtimeEntrypoint`、`aiRuntimeProfiles` 相关模型，不要新增硬编码启动路径。
- `tmux` 是某些 provider/backend 的实现细节，不是所有 Runtime 模式的产品前提。
- 进程状态 key 规则必须兼容现状：普通 dev 进程使用 `projectId`，工具箱进程使用 `${projectId}::toolbox`。

## 3. 架构边界红线

- `renderer` 不得直接依赖 `electron/main` 实现。
- `shared` 不得反向依赖 `main`、`preload`、`renderer`。
- 主进程 domain 之间不要通过页面需求互相偷调内部函数；需要共享时提取明确的 shared helper 或注入依赖。
- 不要把已拆出的 IPC、preload、App、Transcript/Page 区域逻辑重新合并成“大文件”。
- 不要仅为“代码好看”重构 L0/L1 文件；结构性重构必须能说明降低了耦合、重复或风险。
- 遇到跨层大改（主进程 + IPC + preload + store + 多页面联动），必须先给出变更清单再动手。

## 4. 主题与视觉规则

- 视觉方向：克制、温润、留白、低对比、内容优先。
- 优先使用 `src/core/renderer/styles/global.css` 和 `styles/parts/` 中已有 token。
- 卡片优先复用 `surface-card` / `surface-card-hover`，控件优先复用 `quiet-control`，顶部区域优先复用 `app-chrome`。
- 右键查看文件、上下文菜单、轻量浮层等弹层优先复用 `var(--color-popover)` / `var(--shadow-popover)`，并保持半透明模糊质感；不要用过透明的 `card` 背景替代 popover。
- 主色蓝只用于主行动或激活态，不要把蓝色当背景主视觉。
- 禁止新增随意硬编码颜色，尤其是裸 `#fff`、`#000` 和随机 Tailwind 原色。
- 保证深浅色主题都可用，禁止只调一种主题。
- 新增用户可见文案必须接入现有 i18n messages。

### 4.1 兼容与渐进增强

- 桌面端是 Electron（最新 Chromium），手机端是 Capacitor + Android WebView；`packages/file-preview`、`packages/agent-ui` 里的样式和组件两端共用，同一份声明可能一端生效、一端失效。写新样式或新 API 前先想一遍“老运行时上会退化成什么样”。
- 高级写法优先启用，但不能让兼容拖累高级机器：先给一条任何环境都能用的基础值，再用能力检测门控高级写法（CSS 用 `@supports`，JS 用特性探测）。不要为了兼容把能用的地方一起降级成写死的值。
- 不要用“先写实色、再写高级函数”的顺序降级：带 `var()` 的声明在旧引擎解析阶段算合法，取值阶段才发现函数不支持，此时属性直接变 `unset`（`color` 会继承正文色），不会回退到上一条声明。CSS 门控统一写成 `@supports (color: color-mix(in srgb, red 50%, blue)) { ... }`，探测条件里不要放 `var()`。
- 已知案例：桌面 `::marker` 用 `color-mix()` 出蓝色，手机不支持就变成黑圆点；手机端已在 `mobile/src/styles/app.css` 用“`--list-marker` 实色兜底 + `@supports` 走 `color-mix`”修掉。共享包里的其它 `color-mix`（代码块底色、语言标签胶囊、Mermaid 卡片）改动时照此办理。

## 5. 命令与环境红线

- 每次修改代码文件后，必须使用仓库已安装的 Biome 格式化本次实际修改的代码文件：`.\node_modules\.bin\biome.cmd format --write <modified-files>`；只传入本次修改的文件，不要默认格式化全仓库。执行后检查 `git diff`，确认没有覆盖或改变无关改动；若差异主要来自 Biome 对该文件的格式化，即使 diff 较大也无需手动还原。
- 同一轮需求中的代码编辑应先集中完成，再统一执行一次 Biome 格式化；只有格式化后继续修改代码文件时，才再次格式化该文件。文档改动不需要运行 Biome。
- 不得在 WSL 的 `/mnt/d/...` 路径下执行依赖安装或重建，包括 `npm install`、`pnpm install`、`yarn install`、`electron-rebuild`、`node-gyp`。
- 新增第三方依赖或升级大版本基础库时，先向用户列出可用的候选依赖（用途、成熟度、体积、维护状态、与现有技术栈的匹配度等差异），由用户决定选用哪个；用户确认前不落地。
- 未经明确要求，不得执行破坏性命令，例如 `git reset --hard`、批量删除、强制覆盖。
- 不得覆盖、回滚或清理他人已存在改动；工作区已脏时以当前内容为基准。
- Git 提交、暂存、改 refs 等操作按用户要求执行；不要主动 amend。

## 6. 交付前检查

- 改动是否落在正确层级和 domain？
- 是否保持 `renderer -> preload -> main -> service/runner` 的边界清晰？
- 是否同步了 shared 类型、preload API、renderer 调用三侧契约？
- 是否复用了现有 token、组件、store、hook，而不是重复实现？
- `src/core/renderer/components/ui/` 中涉及 Electron 的 UI 是否均使用项目封装组件，而不是系统原生控件或 Electron 原生实现？
- 是否保持 Windows/WSL 行为一致，特别是 `useWsl` 和 Runtime provider 选择？
- 后台批处理是否统一经过 `wsl-background-access` 闸，没有直接触碰休眠 WSL 的 UNC 路径？
- 是否处理了 i18n、深浅色主题、错误态和空态？
- 新特性是否有能力检测门控 + 老运行时降级路径（见 §4.1），且高级机器没有被兼容写法降级？
- 行为或架构规则变化时，是否补充了必要文档？
- 排查用的临时日志/探针是否已全部删除（`grep` 确认无残留），没有把诊断代码带进交付（见 §1.5 临时日志法）？
- 如未运行验证，是否明确说明原因。
