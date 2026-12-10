# Workbench 1.0.98

## Workbench 更新日志

本次更新是一次以「局域网远程访问 + 移动端 App」为牵引的大版本演进：桌面端能力通过远程网关完整延伸到手机端，同时带来了浏览器面板与浏览器 Agent 的架构级重构、本地 Agent 的命令规则/归档/计价、Agent 对话的折叠与虚拟滚动、预览体系与共享组件的系统性抽离，以及会话历史的 SQLite 持久化缓存。

## ✨ 主要更新

### 📱 局域网远程访问与移动端应用（全新）

- 新增 `remote-protocol` 共享协议包：统一鉴权、配对、事件、作用域、DTO / RPC 方法 / 关闭码契约，三端共用
- 主进程新增 `remote-gateway`：局域网服务、连接管理、设备配对、权限与会话校验、命令路由与审计日志，配套 agent / 审批 / 项目 / 文件 / 设备 / 系统控制器
- 支持网络接口选择与主机标识，设置页新增 LAN 远程访问配置面板与草稿 hook
- 打通认证校验与断线恢复：心跳保活、关闭码、自动重连与会话分页，独立端到端测试覆盖
- 新增 Capacitor 移动端工程（Android / iOS）：扫码配对、原生网络插件、专属启动图与图标构建脚本
- 移动端页面成体系落地：聊天、审批、会话、项目、文件浏览、连接与配对、模型选择、队列面板、子代理追踪
- 移动端体验增强：全局通知（NoticeBanner / NoticeToast）、配对提示、下拉刷新、线程/项目排序
- 新增「最近查看的文件」：sqlite 与 localStorage 双后端、跨项目保留 20 条，项目页与弹窗可回看跳转
- 移动端复用共享 UI 与预览能力，Agent 对话/推理/工具卡片改用 `agent-ui` 共享组件

### 🌐 浏览器面板与浏览器 Agent（重构）

- BrowserPanel 从 Webview 迁移到 `WebContentsView`，主进程 `browser-panel-service` 管理生命周期与几何
- 浏览器 Agent 拆分 `browser-run` / `browser-steps`，新增 evaluate 执行器（含风险分级）、inject 注入器、wait 等待引擎（导航 / 元素 / 文本 / 活动 / 事件）
- 新增页面标注：选区高亮与笔记，接入面板托盘与上下文链路
- 新增快照存储与 agent-bridge，统一浏览器 Agent 的 IPC / preload 契约
- 面板交互全面增强：标签拖拽、全屏窗口、卡片重置手势、ToolbarOverflowActions、贴边/四边拉伸/复位几何状态机
- 访客页手势与组合键回传宿主，悬浮窗支持 Ctrl/Cmd+右键拖动（屏幕坐标，避免自激抖动）
- 新增可配置加速键（Ctrl+B / Shift+B / Alt+B、Ctrl+J / Shift+J / `）并接入设置页；新增 BrowserCard 独立窗口与全局快捷键

### 🤖 本地 Agent 能力深化

- 新增项目级命令规则系统与风险分级：解析失败按原文破坏性扫描兜底（critical / dangerous），链式命令分段决策，auto 档放宽日常写法，根/盘符/家目录删除升级为 critical
- 免问规则建议从对话流内联卡片改为会话结束 toast + 弹窗（AgentCommandRulesDialog），支持逐条改写/勾选
- 新增推理过程重放与线协议消息序列化，改造 react-loop、llm-client 与协议定义
- 检查点恢复对话框增强，完善恢复确认与状态展示
- 新增会话归档/恢复：侧栏右键归档、设置页已归档列表与一键恢复，归档索引落盘
- 运行统计增强：单列子代理消耗、会话累计用量、可复制文本摘要与统计对话框
- 子代理轨迹落盘与只读回看：运行中实时刷新、递归折叠，不进入模型上下文
- `read_image` 改为父子共享额度账本，支持去重、压缩丢弃标记与字节预算兜底
- 新增计价与花费统计模型、设置面板、花费卡片；新增发送队列状态管理与排队指示器

### 💬 Agent 对话与交互体验

- 新增通用 `Collapse` 组件（grid-rows 0fr↔1fr 过渡），收起动画结束才卸载，未知高度内容也能平滑开合
- AgentConversation 接入真实虚拟滚动，重写贴底跟随（缓动追帧）与滚动意图判定，时间线定位改走 `scrollToIndex`
- 思考与工具调用切分为「工作过程」分段折叠，组内卡片改虚拟行，仅贴底时自动收起
- 思考块、工具卡、工作过程加入流式尾部渐隐，结束后自动收起
- 修正折叠区滚动跟随：区分用户主动滚动与流式长高，上滚立即解除跟随，避免双方争抢 scrollTop
- 提问卡支持折叠、补充说明步骤、键盘切题与作答进度持久化

### 📁 文件预览与共享组件抽离

- 新增 `packages/file-preview` 共享包：Markdown（Mermaid/流程图/架构图/表格）、代码、CSV、图片、PDF 预览
- 文件预览新增最近文件侧栏：搜索、单条移除、清空确认、折叠轨悬浮卡、长按调宽与未保存拦截
- 字号与左右留白统一为「点开输入 + 滚轮步进」数值控件，留白默认 22px（0–240px）并多页共享
- 抽出 `useBrowserPanelDockSlot` 统一第三列停靠槽位，窄视口自动退回悬浮
- 新增 `previewMouseGesture`，将访客 webview/iframe 鼠标序列还原为宿主事件，右键手势跨面板不中断
- HTML 预览改为双主题变量 + `prefers-color-scheme`，主题同步 `nativeTheme.themeSource`，用 ResizeObserver 同步 guest 视口；新增「在浏览器面板打开」入口

### 🧠 Agent 会话历史 SQLite 缓存（全新）

- 基于 `node:sqlite` 构建缓存层，含 sessions 元数据表与 meta 配置表
- 批量 upsert、按项目查询、增量续读锚点与全量扫描后的 stale 清理
- 建立 fts5 trigram 全文索引，支持会话聚合检索、摘要片段与短查询回退
- 加入 schema 版本迁移（v1→v2）、WAL 模式与慢事务采样监控
- 损坏时保留 `.corrupt` 副本并重建，fallback 路径避免 Windows 删文件失败阻塞启动；`clearAll` 不触碰独立的 `handoff.db`

### 🔀 Git 与 AI Commit

- 新增 AI Commit 配置体系：统一 `ai_commit_config.ps1` 配置脚本与配置项，重构 auto_commit / ai_split_plan 接入
- 重构设置页 AI Commit 面板的配置交互，同步共享类型与 ai-commit-service 能力
- 新增技能脚本并更新 SKILL.md 说明

### 📝 转录、需求池与文档

- `TranscriptReferenceDrawer` 重构为 `TranscriptReferencePanel`，新增 `CollapsedSidebarCard` 折叠态卡片
- 重构 TranscriptPage / Sections 布局，调整 SessionHistoryPanel、RequirementsPage、DetailAiCommitPanel、AgentWorkspaceSidebarFrame
- 重写 README 与 docs/README，新增六张移动端界面截图；新增 remote-mobile-boundary 能力边界裁决表
- 更新 AGENTS.md 协作规则

### 🔧 其他优化

- 新增文本选中右键菜单，抽取为共享组件并接入 i18n 与上下文宿主
- 新增 CodeFileTreeCard 文件树卡片，扩展级联菜单与右键菜单
- 补充大量单元测试：浏览器/等待引擎/CSS 注入、命令策略、远程网关与移动端、SQLite 缓存、Agent 计划与排序、预览手势、AI Commit 等

## 📦 本次版本

从局域网远程访问与移动端 App 的完整闭环（配对、聊天、审批、会话、项目、文件），到浏览器面板与浏览器 Agent 的架构级重构、本地 Agent 的命令规则与运行治理、Agent 对话的折叠/虚拟滚动体验、预览与共享组件的系统性抽离，再到会话历史的 SQLite 全文检索缓存，Workbench 把「桌面 + 手机同源协作」与「本地 AI 开发工作台」进一步打通：在同一个工作空间里，随时随地继续你的项目、代码与 AI 协作。
