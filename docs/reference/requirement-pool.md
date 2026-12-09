# 需求池（.yworkbench/requirements）

项目内的「记下来 → 排期 → 派发给 agent → 回收验收」闭环。**md 文件是权威来源**，renderer 只镜像列表与详情缓存；外部编辑器或 agent 直接改文件后，watcher 会推一次刷新。

## 文件约定

```
<项目根>/.yworkbench/requirements/<id>.md
```

- `<id>` 直接可读：`<标题片段>-<6 位随机码>`，例如 `转录页支持导出单条记录-1a2b3c.md`。
  - 标题片段由 `requirementSlugFromTitle()` 清洗：NFKC 归一、保留汉字/字母/数字、把空格与 `/ \ : * ? " < > |` 等换成 `-`、截断到 40 字；纯符号或空标题回退为 `req`。
  - 随机码在创建时生成，同一标题重复创建不会互相覆盖（`allocateId()` 会先探测文件是否已存在）。
  - **id 不跟随改名**：之后编辑标题只改 frontmatter 的 `title`，文件名保持稳定，因此已贴给 agent 的路径和派发记录里的 `packagePath` 不会失效。
- 扫描器 `requirementSlugFromFileName()` 只接受：首字符为字母/数字/汉字、总长 ≤80、无 `..`、无空白、结尾不是点或短横线、且避开 Windows 保留名（`CON`/`NUL`/`COM1` 等）；不合格的 `.md` 会被跳过，不会半解析成条目。
- 目录内自带 `.gitignore`（内容 `*` + `!.gitignore`），因此需求默认**不进 git**，也不需要改动项目根的 `.gitignore`。
- frontmatter 只使用扁平标量，方便外部工具按行改写：

```markdown
---
id: "转录页支持导出单条记录-1a2b3c"
title: "转录页支持导出单条记录"
status: scheduled
priority: high
tags: ["transcript", "export"]
source: manual
createdAt: 1764057600000
updatedAt: 1764057600000
scheduledAt: 1764072000000
dispatchAgent: "claude"
dispatchTarget: "p1abc"
dispatchMechanism: prompt-injection
dispatchLaunched: true
dispatchPackage: "/repo/.yworkbench/requirements/转录页支持导出单条记录-1a2b3c.md"
dispatchThread: "m1a2b3c-9d8e7f" # 仅内置 Agent 派发会写：绑定的会话 id
dispatchedAt: 1764072000000
---

## 目标

先读 [src/core/renderer/pages/TranscriptPage.tsx](src/core/renderer/pages/TranscriptPage.tsx#L40) 再动手。
```

- `scheduledAt` 为本地时间戳（`tonight` = 当天 20:00，`weekend` = 最近的周六 00:00）；缺省表示未排期。
- 引用继续用标准 `[]()` 链接：读取时由 `extractRequirementLinks` 现算 `links` 与 `excerpt`，不落盘、不要求工具书写。
- `parseRequirementFile` 对「无标题」「id 不安全」的文件返回 `null`，扫描时直接跳过，不会半解析。

## 状态机

`todo → scheduled → dispatched → verifying → done`，`dropped` 为软删除。转移表在 `src/core/shared/requirement/requirement.rules.ts`：

- **`verifying` 只能从 `dispatched` 进入**——这条边就是「派出去有没有人收尾」的可见性保证。
- `done` / `dropped` 可回到 `todo`/`scheduled`（重开），`dropped` 不能直接跳到 `done`。
- 排期与状态互相校正：未排期条目写入了 `scheduledAt` 会自动进入 `scheduled`；清除排期则回到 `todo`；但**不会覆盖** `done`/`dropped`/`dispatched`/`verifying`，避免点「放弃」时被排期反噬。

## 页面布局（三栏）

`RequirementsPage.tsx` 的 grid 是 `文件树 | 查看区 | 需求列表`，两栏都可折叠（`useProjectSidebar` 的 pane 分别是 `requirements` 与 `requirements-list`，折叠轨宽度 44px、长按边界可拖宽，状态记在 localStorage）。折叠后轨道上各有一个栏目按钮，点开用 `CollapsedSidebarCard` 浮层卡片直接复用展开态内容（文件树 / 需求列表），与 code 页文件树卡、会话页、AI 提交页、Agent 页折叠轨同一套交互：

- **左：项目文件树**（`RequirementFileTreePane.tsx`）直接复用代码页的 `CodeFileTree`，Ctrl/Shift 多选语义一致；树状态由 `useRequirementFileTree.ts` 持有（根目录 + 懒加载展开目录 + `onProjectTreeChanged` 防抖刷新），**不带**代码页的搜索/内容搜索/快照恢复链。因为本页面没有搜索视图，`onSearchInFolder` 省略后 `CodeTreeContextMenu` 不渲染「在文件夹中搜索」项。
- **中：查看区**（`RequirementViewerTabs` + `RequirementDetailView` / `RequirementFilePreview` + 底部 `RequirementComposer`）。标签是「最近查看」历史（`requirementPage.draft.ts`，上限 8 条、可关闭）：`pushViewHistory` 只在没见过时**追加到末尾**，点已有标签不动位置（恢复时取最后一条 = 最近看的），文件按类型只读预览：text→`MonacoTextViewer`、markdown→`MarkdownPreviewSurface`、image→`FileImageViewer`，其余给「在代码页打开」。查看区**只读**，编辑仍回代码页。
- **右：需求列表**（`RequirementList.tsx`）只剩分桶时间线与行内动作（今晚 / 派发 / 往下一步）；折叠成轨时保留状态点，悬浮可展开。
- **筛选进头部**：`RequirementFilterMenu.tsx` 是头部一个按钮 + 一个下拉（`useDropdownLayer`），内部分「状态 / 标签」两节，计数来自当前 summaries。原先的左栏 `RequirementFilters` 卡片已删。
- **Agent 页右 rail**：`pages/agent/AgentRequirementRail.tsx` 把当前项目的需求池挂到内置 Agent 页右侧（`AgentWorkspaceSidebarFrame` + `useProjectSidebar` pane = `agent-requirements`，与左侧工作区同款的悬浮分隔线：hover 浮出折叠钮、按住拖宽）。折叠后 rail 改为**悬浮在内容区上**、不再占列宽：主内容延伸到最外侧，滚动条停在最外缘，悬浮轨与卡片本身 inset 出 `--scrollbar-size`，空白处放行底层点击。没有可列出的需求时折叠态只留标准的展开按钮卡（沿用折叠轨原有样式），不渲染空的条目卡。行内只放状态点/标题/状态/排期/优先级/标签与一个派发按钮，点击行用 `ToolbarPopover`（`placement="left-top"`，portal 到 body）弹出侧向卡片看正文、复制 prompt、跳需求页；卡片里若已有绑定的 `threadId`，可以直接跳回对应会话。
- **全局 Agents 页同样有需求 rail**：项目 Agent 页与全局页共用 `AgentWorkspaceSidebarFrame`（折叠/拖拽/折叠轨一套逻辑）和 `AgentsWorkspaceSidebar`（`mode: 'project' | 'global'`，只换左侧内容）。全局页的右 rail 跟随当前对话/选中项目（`chatProjectId`），派发与绑定跳转逻辑相同；「在需求页打开」通过 `window:navigate-main` 交还主窗口，并带 `?requirement=<id>` 让需求页定位。全局页左栏「最近对话」与「项目」之间有一条横向分隔线（`AgentsSidebarSectionResizer` + `useAgentsSidebarRecentHeight`）：按住上下拖动改高度，双击回到默认，偏好记在 localStorage `app:agents-sidebar-recent-height`；高度会按容器实际高度重新钳制，「项目」区块始终至少留 96px；展开态与折叠轨浮层卡片**共用同一条记录**（`compactRecent` 只决定没拖过时的默认高度：卡片 132px、展开 272px），两处都能拖，双击分隔线回到默认并清掉记录。

## 录入：对话框 + AI 生成元信息

中栏底部的对话框只写自然语言描述，标题、优先级、标签、排期由 AI 生成（`RequirementComposer.tsx`，从 `RequirementList` 拆出）：

`RequirementComposer` → `store.generateRequirementMeta` → `requirement:generate-meta` → `requirementService.generateMeta()` → `requirementGenerate.generateRequirementMeta()`。

### 输入框里的引用标识

- **形态**：正文里就地写标准 Markdown——文件 `[src/a.ts](src/a.ts)`、目录 `[src/](src/)`、图片 `![...](./.attachments/x.png)`，位置就是用户摆放的位置，不再有「攒着、发送时才追加到正文末尾」那一步。`requirement.inlineRef.ts` 是这件事的唯一事实来源：`parseInlineRefs` 只认「label 与 target 相等」的路径引用和 `./` 开头的图片，用户手写的普通链接原样当文本。
- **实现是 contenteditable**：输入框不用「透明 textarea + 镜像层」了——那条路的底色块必须罩住原始 Markdown 字符，宽度永远等于 `[README.md](README.md)` 那么长，胶囊画得再短也压不下来。现在正文由**文字节点 + 胶囊节点混排**：胶囊是 `contenteditable=false` 的 `<span>`，只画「图标 + 末段名 + 上色后缀」，宽度贴合它显示的内容；那截 Markdown 存在胶囊自己的 `data-ref-md` 上，序列化时原样写回，所以落盘格式、查看区渲染、派发给 agent 的 description 全都不变。DOM↔正文下标换算与增删搬移都在 `requirement.richInput.ts`（`serializeComposer` / `insertComposerChip` / `insertComposerText` / `moveComposerChip` / `removeComposerChip` / `setComposerMarkdown` / `composerOffsetFromPoint` / `composerCaretRect` / `syncComposerChipColors`），它依赖真实 DOM，不进 node 测试。图标由 React 渲染进一份隐藏模板（`.requirement-composer-icon-template`，`REF_ICON_KEYS`），建胶囊时 `cloneNode` 过去，lucide 映射仍旧只有 `requirement.refIcons.ts` 一份。
- **上色**：颜色按 `inlineRefColorKeys` 的 FNV-1a 哈希从五档 `azure/teal/amber/violet/slate` 里固定取，和上一枚撞色就往后挪一档，保证相邻标识不同色且不随机跳色；`syncComposerChipColors` 在每次插/删/搬之后按正文顺序把 `data-ref-color` 写回节点，图例和正文不会各染各的。色号→tint/底/描边三层在 `requirements-page.css` 用 `data-ref-color` 映射（`--color-ref-*` 深浅色各一份），图标与后缀跟着 `--color-ref-tint` 上色，完整路径不铺开、靠悬浮 tip 看。
- **标识是整体**：contenteditable 本来就不允许光标停进 `contenteditable=false` 的子节点里——方向键跳过整枚、退格/删除一次吃掉整条、选区也只能整块覆盖，所以不再需要吸附落点与扩选区删半截的补丁，用户也就没法就地改路径文字（要改只能删掉重插或拖走）。
- **插到哪里**：一律插在光标处（`composerCaretOffset` 每次 `selectionchange` 记进 `caretRef`）。从文件树拖入时用 `composerOffsetFromPoint` 取落点，命中胶囊就按左右半边吸到它的外沿；回形针弹层、粘贴图片会让输入框失焦，退化成上一次记录的光标，再退到文末。
- **拖动换位**：`pointerdown` 命中某枚胶囊就接管这次拖拽（`preventDefault` + `setPointerCapture`），拖拽期间被拖的胶囊降到 35% 透明度，落点画一条插入指示线（`composerCaretRect`，坐标相对 `.requirement-composer-field`），松手 `moveComposerChip` 搬迁并把光标停在胶囊后。指示线要**任何落点都画得出来**：折叠 Range 在胶囊边界、`<br>`、块起点这些地方量到的是零高盒子（旧实现直接 return null，线在指针底下消失，看起来就是"没跟着走"），所以按单位序列取边缘盒——文字量落点左侧那个字符（落在行首就量右侧那个，折行时取该侧最后/最先一段才落在正确的行上），胶囊取自己的左/右沿，换行符没有自己的盒子就按落在断点哪一侧向左右邻居借。落点同理先把屏幕坐标夹回输入框矩形再命中（`composerOffsetFromPoint`），指针滑到正文上下的留白或行尾之后也给得出落点。悬停 `cursor: grab`；拖拽期间在 `documentElement` 上挂 `.requirement-composer-ref-dragging`，CSS 用它和它的后代 `cursor: grabbing !important`——光标只认指针命中的那个元素，只给胶囊或输入框设的话，指针一滑出那几十像素就退回 `text`/箭头。类名由 `markRefDragging` 统一开关，`pointerup`/`pointercancel`、换项目和卸载都关掉，不会残留全局光标。胶囊自己 `draggable=false`，免得浏览器把路径文字当成原生拖拽载荷。
- **回形针搜索**：`FolderFileSearchPopover`（`searchProjectFiles` 全项目搜索）走 `bottomY` **下沿锚定**——下沿贴住按钮上沿 8px、结果变多时向上生长，不会把输入框顶走；上方放不下整块 380px 时回落成贴视口顶部定位（代码页不传 `bottomY`，行为不变）。选中一条就插在光标处。
- **图例行**：`RequirementComposerAttachments.tsx` 的胶囊全由正文解析而来，图标与末段名和正文标识走同一套 `REF_ICONS` / `inlineRefChip`，色号由 composer 传入的 `colorKeys`（= `inlineRefColorKeys(tokens)`，按 refs 下标对齐）染 `data-ref-color`，两处一看就对得上；图片仍旧是缩略图，点开 `ModalShell` + `ZoomPanViewport` 看大图。✕ = 摘掉正文里那枚胶囊（走 `token` 类提交，可 Ctrl+Z），点路径胶囊 = 回左侧文件树定位（见下），底部一行 `requirement.composer.insertHint` 小字讲清「引用是整体、可拖、退格删整条、可撤销」。图片落盘仍在 `.yworkbench/requirements/.attachments/`（`requirement.imagePaste.ts`），✕ 不删盘上文件。
- **喂给 AI 的描述**：`toRequirementPrompt` 把图片标识整段去掉（模型看不到图）、路径标识退化成纯路径文字，普通链接与正文原样保留，再收拢空行。`onCompose` 收到的仍是 `{ prompt, contentMd }`，只是 `contentMd` 现在就是正文本身。
- **从文件树拖进来**：`CodeFileTree` 的行 `draggable` 由 prop `draggableNodes` 打开（**文件与目录都可拖**，置灰项除外），拖出写的是 `code.treeDrag.ts` 的自定义 MIME（只有项目相对路径，没有 `dataTransfer.files`，所以不会撞 `GlobalProjectDropListener` 的项目导入）；多选时拖走整个选中集合。目录在载荷里保留尾斜杠（`toDragPathEntries` 查 `nodeLookup` 补上），composer 侧 `toRequirementPathReference` 据此还原 kind。
- 正文渲染都在中间查看区：`createMarkdownComponents` + `MarkdownPreviewSurface`（`activeRelativePath = .yworkbench/requirements/<id>.md`），图片可见；正文里的文件链接点击后**就地预览**（跳历史标签），目录引用则 `revealFolder(path, 'directory')` 在系统文件管理器打开。
- **点引用胶囊 = 回左侧定位**：`RequirementsPage.handleActivateReference` 先展开左栏（折叠时），文件同时 `handlePreviewFile` 在中间查看区打开；再 `useRequirementFileTree.revealRelativePath` 用代码页的 `expandTreePath`（最深祖先优先、逐层 `loadDirectory` 懒加载）展开祖先链——目录引用顺带展开自己——然后递增 `treeLocateRequest` token 交给 `CodeFileTree` 的 `locateFolderRequest`（rAF 重试 `scrollTo(path,'center')` + `code-tree-row--located` 1.8s 闪色 + 抑制跟随滚动），并把该路径经 `tree.selectedPaths` → `CodeFileTree` 的 prop `selectedRelativePaths` 写成树上的选中集合（数组引用变化时写一次，之后用户的 Ctrl/Shift 多选自由接管；懒加载途中行还没渲染则等 `nodes` 变化补写）。换项目时 `useRequirementFileTree` 会清掉这个外部高亮。
- **草稿持久化**：`requirementPage.draft.ts` 只存 `{ text }`（引用标识本来就在正文里），按 `app:requirements-composer:<projectId>` 写 localStorage，停手 400ms 落一次盘，发送后清除；读到老版本的 `images` / `files` 列表会把它们的 Markdown 拼回正文末尾，不让用户丢引用。生成通道偏好仍走 `config.requirementDispatch.composerSource`。
- **编辑回填（不再有编辑弹窗）**：查看区「编辑」按钮 → `handleStartEdit` 把需求正文 `fillComposer` 回填进输入框（`restoreRequest` token 触发，记进撤销栈可 Ctrl+Z），编辑态下 `schedulePersist` 短路、不覆盖项目草稿；发送键换成保存（`Save` 图标），`onCompose` 走 `updateRequirement({ title: 引导条标题 || 原标题, contentMd: 正文 })`，失败时正文原样留在框里重试。标题在输入框上方的 `RequirementComposerGuides` 编辑条就地改，✕ 退出编辑（有改动则挤进队列）。`RequirementEditorDialog` 只剩创建（头部「记一条」）。
- **暂存队列**：编辑/取回把输入框原有内容挤进上方引导区的队列条（`readComposerQueue` / `writeComposerQueue`，`app:requirements-composer-queue:<projectId>`，上限 6 条 FIFO、空文本不落队）。条目带 `requirementId` 时取回会直接回到那条需求的编辑态；取回=与当前内容**交换**（当前内容回队尾），不催保存。换项目时队列跟着重载。
- **取消发送**：生成中右下角出现「取消」按钮（`Ban`），页面把 `requestId` 随 `generateRequirementMeta` 传下去，主进程按 `requestId` 注册 AbortController（`requirementGenerate.ts` 的 `inflightGenerations`），`requirement:generate-cancel` → `cancelRequirementGenerate(requestId)` 掐掉 fetch / kill agent 子进程；renderer 侧 `inflightGenerateRef` 标记不匹配即丢弃迟到结果，并把发出去的正文 `fillComposer` 退回输入框（不进队列）。
- **撤销**：栈仍旧自己管（`requirementComposerHistory.ts` 存 `{ past, present, future, mergeable }`，快照含正文 + 光标，上限 80 步），因为胶囊是命令式插拔 DOM 的，浏览器撤销环认不认这些改动没有保证。打字类改动在 900ms 内合并成一步（Ctrl+Z 一次退一段），标识插入/删除/搬移单独成步；撤销与重做用 `setComposerMarkdown` 按快照正文重建胶囊再把光标搬回去；`Ctrl/Cmd+Z` 撤销、`Ctrl+Shift+Z` / `Cmd+Shift+Z` / `Ctrl+Y` 重做，发送或换项目时整栈重置。普通文字粘贴走 `execCommand('insertText')`，只取纯文本，不把外部样式带进正文。

### 生成通道

- 两条通道，偏好记在 `config.requirementDispatch.composerSource`（对话框右下角胶囊可切）：
  - `model`：复用「AI 提交」的 activeProfile/baseUrl/model（`config.aiCommit`）直接 fetch 补全接口，45s 超时；URL 命中 anthropic 时走 `/messages`，否则走 `/chat/completions`。
  - `cli`：Agent 取的是**项目的 AI 启动配置档**（`project.aiRuntimeProfileId` → 没单独设过就落 `config.activeAiRuntimeProfileId` → 内置默认，由 `resolveProjectAiRuntimeProfileId` 算），renderer 把 profile **id** 作为 `agent` 传下来，主进程仍走 `pickRequirementAgentProfile()`（id 优先匹配）从 `config.aiRuntimeProfiles` 取档 `spawn` 一次性执行（codex 用 `exec -`，其余用 `-p`），**prompt 只走 stdin**，避免把用户正文拼进命令行；120s 超时后 kill。
- 提示词与解析都在 `src/core/shared/requirement/requirementMeta.ts`（纯函数）：只要求一个 JSON 对象，并明说「不读文件、不执行、必须给出 JSON」；解析按字符串感知扫出所有平衡的 `{...}` 块逐个尝试（优先带 title/name/summary 的对象，容忍尾逗号与多对象噪声），`extractRequirementMetaCandidates` 把多个可解析块全部提成候选供用户挑；由 `test/shared/requirement.meta.test.mjs` 覆盖。
- **通道到底用哪个配置，胶囊自己说**：`src/core/shared/requirement/requirementSources.ts` 是唯一事实来源——`resolveRequirementModelCredentials()`（active profile → 首个 profile → `aiCommit` 顶层字段，`apiKey` 只留在主进程）与 `pickRequirementAgentProfile()`（按 id/command/cli/name 忽略大小写匹配，否则取首个）同时被 `requirementGenerate.ts` 和 renderer 使用，所以展示的永远是真正会执行的取值。中栏胶囊在**选中**的那个后面追加取值（`模型直连 · gpt-4o-mini` / `本机 Agent · codex`），缺配置就显示 `· 未配置`；悬浮用项目 `Tooltip`（`delayMs` 80ms）展开 profile 名 + 端点域名 / 执行模式，未配置时直接讲缺什么；行尾齿轮按当前通道跳 `/settings/ai` 或 `/settings/runtime`（页面只读展示，改配置回设置页）。由 `test/shared/requirement.sources.test.mjs` 覆盖。
- **本机 Agent 可就地换档**：选中的那颗「本机 Agent」胶囊**再点一下**弹出 AI 运行配置档下拉（未选中的通道点它仍只是切通道，所以一次点击就能切）。下拉用 `components/ui/dropdown` 的 `useDropdownLayer` + `dropdownSurfaceClassName`，并且**必须 `createPortal` 到 `body`**——输入框那张卡是 `.surface-card`，带 `backdrop-filter`，会把后代的 `position: fixed` 收进自己的坐标原点，就地渲染会偏到别处去。一行一档：`getAiRuntimeProfileCli` 决定图标（codex→Terminal，其余→Bot）、`getAiRuntimeProfileLabel` 做主标题、副标题是「原生配置 / 自定义配置（复用 `settingsRuntime.profileKind*` 文案）· command」，命中的那档 `menuitemradio` + `Check`；**列表要在内层滚**——`dropdownSurfaceClassName` 是 `overflow-hidden`（圆角裁切），所以标题与底部提示固定、中间那层 `data-agent-menu-list` 挂 `overflow-auto`，可用高度由 `ResizeObserver` 量外壳 `clientHeight` 减去上下 padding 与相邻节点得出（配置档多到超过 300px 也不会把提示挤出可视区）。选项就是设置页「创建多个 AI 启动配置」那一份 `config.aiRuntimeProfiles`（空列表时退回 `defaultAiRuntimeProfiles()`）。点档 → `setProjectAiRuntimeProfile(projectId, profileId)`，写的是 `project.aiRuntimeProfileId`（顺带同步 `project.cli`），所以**这里换档 = 换项目的 AI 启动配置**，按项目持久化而不是记全局偏好；派发弹窗的「设为默认」（`requirementDispatch.defaultAgent`）是另一条链，互不覆盖。选完把焦点与光标送回输入框（`setComposerCaret(caretRef.current)`），换档不用重新点进去。
- **成功即直接建卡**（`createRequirement({ title, priority, tags, scheduleMode, contentMd: 描述 })`），中间查看区就地改，不再加确认表单。
- **失败不 throw**：返回 `{ ok:false, error, fallback, raw }`，`fallback` 是按文本规则猜的标题/优先级/排期（`heuristicsRequirementMeta`），`raw` 是 AI 原始输出（截断 8k）。页面不再弹窗，而是在中栏查看区开一个 `kind:'aiDraft'` 的历史标签（`RequirementAiDraftPane`）：原文可选中（划词「设为标题 / 追加到正文」）、候选一键采用、字段可改、通道可切换重试；保存时 `appendedMd` 拼在 `contentMd` 之后落盘。该标签只活在内存里，`readViewHistory` 的 `isViewTarget` 不认 `aiDraft`，刷新后自然消失。
- `requirement:create` 支持 `scheduleMode`（与 `scheduledAt` 二选一，档位在主进程按同一套 `resolveScheduleAt` 落地）。

## 派发链路

两条通道共用 `requirement:dispatch` → `requirementService.dispatch()`，靠 `RequirementDispatchPayload.via` 分流：

- **外部 CLI**（缺省）：`startTargetRuntime()` → `runtimeService.startRuntime()`，与 agent-history handoff 同一条注入链；应用侧拿不到 CLI 会话 id，所以派发后要靠扫描认锚点。
- **内置 Agent**（`via: 'local-agent'`，agent id 为保留值 `REQUIREMENT_LOCAL_AGENT_ID = 'local-agent'`）：主进程注入的 `startLocalAgentRun` 直接调 `localAgentService.startRun()`，把需求 prompt 作为当前会话的新一轮（`threadId` 为空则新建）。成功后 `mechanism=local-agent`，并把返回的 `threadId` 写进派发记录（frontmatter `dispatchThread`）——**只有内置 Agent 能在内部直接绑定会话**，因此不需要转交文件，也不走 CLI 的扫描认锚点。
  - Agent 页右 rail 的「派发」走同一条链：`threadId` 取当前选中的会话，没有就新建；派发后自动选中新会话。项目已有运行中的会话、或未配置可用模型时 rail 直接禁用并给提示。
  - 需求页派发弹窗新增「内置 Agent」胶囊（可用性由 `localAgentConfig.enabled` + 至少一个可用模型判断）；成功后弹窗里可直接「打开绑定会话」，需求详情里的「打开派发的会话」也优先按 `dispatchThread` 直跳 `/project/:id/agent`（`state.focusThreadId`），旧记录没有 `threadId` 时仍回落原扫描逻辑。

- **Agent 走拉起模板表**（`shared/agentHistory/agentLaunch.ts`）：每家记好命令体、提示词注入位与免确认 flag（从各家 `--help` 推导，交互 TUI 优先），弹窗里选中 id 即命中模板（`buildAgentLaunchProfile`），不把整条手填命令当拉起方式。`bl` 不是编码 agent，已剔除。带 flag 的长命令等自定义值仍走旧链路 `AiRuntimeProfile{command:agent, args:[prompt]}` 原样执行，作为「自定义配置档」兜底组显示；command 恰好等于模板名的配置档不在兜底组重复出现。
- **可用性探测**：弹窗打开时 `requirement:providers-detect` 按项目落点环境探测（WSL 路径用 `wslBridge.execBashInteractiveLogin('command -v …')`，与 tmux 会话同款 PATH 口径；其余 `where.exe`），未检测到的 provider 置灰标「未检测到」；探测未回前不置灰。
- prompt 正文首行是 `[#<需求 id>] ` 锚点 + 需求文件路径（`<dir>/<id>.md`），agent 有项目读写权即可自行展开上下文，因此 v1 不需要单独的打包/传输层。锚点的作用见下一条。
- **会话源与拉起模板同一处声明**：agent-history 内置 7 家 provider（`claude/codebuddy/codex/qodercli/qodercli-cn/grok/workbuddy`，见 `agent-history/provider-registry.ts`），provider 契约带 `launch` 字段并引用 `BUILTIN_AGENT_LAUNCH_TEMPLATES`，转交 / 派发 / 续聊三条链都读它（`agent-history/agent-launch.ts` 的 `resolveAgentLaunchTemplate`，provider 自带优先、内置表兜底）。qoder 两家复用 claude 同款 JSONL 解析（工厂参数化根目录 `~/.qoder(.cn)/projects`，claude/qodercli 的 `-r, --resume` 已按各自 `--help` 确认，未安装的 qodercli-cn 靠 `capabilities.nativeResume=false` 关闭续聊）；grok 扫 `~/.grok/sessions/<encodeURIComponent(cwd)>/<uuid>/chat_history.jsonl`，会话 id 取目录名、cwd 由目录名反解，`-r, --resume` 同样按 `--help` 确认。opencode 的会话在 SQLite（`~/.local/share/opencode/opencode.db`），文件型 provider 契约暂不适配，未纳入会话源，只保留派发模板。
- **「只有桌面端」是 provider 的显式声明**：workbuddy 与 codebuddy 同款行形态（`type='message'` + `image_blob_ref`），但没有任何命令行入口，于是 `launch: null` 而不是「表里查不到」——解析器认出显式 `null` 后不再回落内置模板，也不再拿 agent 名当命令试。由此三条链自动对齐：续聊回 `RESUME_UNSUPPORTED`（详情页按钮置灰 + 悬浮说明「仅支持查看与转交」）、转交目标为它时不盲试 spawn、直接按手动加载记账（转交记录里复制加载提示），需求派发目录（`BUILTIN_AGENT_LAUNCH_IDS`）本就不含它。渲染层看到的 `resumeSupported / launchSupported / autoApproveSupported` 全部由 `provider-admin.ts` 从同一处能力声明派生，判据与 `resume-service` 的放行条件一致，避免「界面点亮、点了才报错」。
- 拉起成功：`status=dispatched`、`mechanism=prompt-injection`、`launched=true`。
- 拉起失败或 **WSL 目标**（上游降级为 manual）：状态不变，返回 `mechanism=manual` + 完整 prompt，弹窗里复制后手动粘贴；`dispatch.launched=false` 会在查看区标出「需手动粘贴」。
- **派发记录 → 会话是「按需认锚点」，不落库**：拉起链是 fire-and-forget（`runtimeService.startRuntime` 只回 boolean，spawn 用 `stdio: 'ignore'`，CLI 跑在自己的终端窗口里），应用侧永远拿不到 CLI 的会话 id，id 只在扫描后的缓存行里。于是两条派发链都在 prompt 行首写 `[#<记录 id>]`（`shared/agentHistory/dispatchMarker.ts`，需求用需求 id、handoff 用 `hnd-*` 记录 id），它成为会话首条 user 消息的一部分；点「打开派发的会话」时走 `agent-history:match-dispatch` → `agent-history/dispatch-match.ts`，按 `cache.listByProject(targetProjectId)` 的 `title`/`previewMessages` 命中锚点，未命中先强制扫一次再认。命中才 `navigate(/project/:targetProjectId/sessions, { state: { focusSessionKey } })`，认不出就在原地提示重试——不做「先跳过去自己找」。限制：各家把 title 截到 120 字（行首标记因此永远可见），但长会话的 preview 只保留最后 N 条，首条消息滚出后可能认不出。

## 分层落点

| 层 | 位置 |
| --- | --- |
| 契约与纯规则 | `src/core/shared/types/requirement.ts`、`src/core/shared/requirement/*` |
| 主进程 | `src/core/electron/main/requirement/{requirementRepository,requirementService,requirementGenerate,requirementFilesWatcher}.ts` |
| IPC | `src/core/electron/main/ipc/registerRequirementIpcHandlers.ts`（`IPC.REQUIREMENT_*`） |
| preload | `src/core/electron/preload/invokeApi.requirement.ts`、`subscriptions.ts` 的 `onRequirementFilesChanged` |
| 状态 | `src/core/renderer/stores/appStore.requirementSlice.ts` |
| 页面 | `src/core/renderer/pages/RequirementsPage.tsx` + `pages/requirements/*`，pane 为 `requirements`（文件树）与 `requirements-list`（需求列表）；Agent 页（项目 `pages/agent/AgentPage.tsx`、全局 `pages/agents/GlobalAgentsPage.tsx`）共用 `AgentWorkspaceSidebarFrame` + `pages/agent/AgentRequirementRail.tsx`（pane `agent` / `agents` / `agent-requirements`） |

`canMoveRequirementStatus`、`resolveScheduleAt`、`requirementDayBucket`、`buildRequirementPrompt` 均由 `test/shared/requirement.rules.test.mjs` 覆盖，两条通道的取值解析（模型 profile 优先级、Agent 匹配）由 `test/shared/requirement.sources.test.mjs` 覆盖；草稿读写、暂存队列（空文本不落队、上限 6 条 FIFO、脏数据过滤）与历史标签顺序由 `test/renderer/requirementPageDraft.test.mjs` 覆盖，正文里的引用标识解析（形状、图标与末段名、色号不连续）与退化成 AI 描述由 `test/renderer/requirementInlineRef.test.mjs` 覆盖，撤销栈的合并、上下栈、去重、上限由 `test/renderer/requirementComposerHistory.test.mjs` 覆盖，拖拽载荷由 `test/renderer/code.treeDrag.test.mjs` 覆盖；`requirement.richInput.ts` 是 DOM↔正文换算，依赖真实 contenteditable 排版，没有 node 测试，改它要手测（打字、退格删整枚、拖拽换位——含指示线是否一路跟着指针、拖拽全程是否一直是 grabbing、粘贴图片、撤销重做）。

## v1 暂缓

看板拖拽泳道、全局快捷键捕获窗、首页跨项目「今日待办」卡、从 agent 会话自动回填状态。
