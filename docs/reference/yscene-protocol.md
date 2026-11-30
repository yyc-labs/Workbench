# YScene 协议参考

`.yscene` 是 Workbench 的文件化可视化场景协议：Agent 只用普通文件（一个 JSON 清单 + 若干独立 SVG 模块）
描述「有哪些图形、它们怎么摆、彼此什么关系、点了要做什么」，Workbench 负责把它们合成一个可缩放、可交互的场景。

代码位置：`src/core/domain/yscene/`（协议、校验、几何、组合、自动布局输入），
`src/core/renderer/pages/code/scene/`（模块加载、SVG 处理、渲染与交互），
入口 Viewer：`src/core/renderer/pages/code/viewers/FileYSceneViewer.tsx`，
可运行示例：`docs/examples/yscene/architecture.yscene`（骨架）+ `docs/examples/yscene/parts/*.json`（分片），
`docs/examples/yscene/pipeline.yscene`（分组 + 自动布局 + text/mermaid 模块 + 跨场景出口桩）。

## 1. 设计边界

| 约定 | 说明 |
| --- | --- |
| 文件即事实来源 | 不入库、不注册、不建 API；Agent 写文件，Workbench 读文件 |
| 视觉与结构分离 | SVG 只画自己那一格；摆位、连线、层级由场景清单掌握 |
| 交互与内容分离 | 只允许白名单 Action，SVG 内不写脚本、不写事件 |
| 增量更新 | 改一个 SVG 只重载那一个模块，视口状态保留 |
| 优雅降级 | 清单坏 → 显示原文 + 诊断；单模块坏 → 只坏那一格 |

已交付：Group 分组、自动布局（ELK layered）、跨场景连线（出口桩）、多类型模块（svg / text / mermaid）——见 §3、§5、§8。
仍不做：跨场景的坐标联动（出口桩只指向目标场景，不读它的布局）、把外部模块类型接成运行时插件（`sceneModuleLoaders` 是预留接缝，新增类型仍需在本仓登记一条）。

## 2. 目录约定

资源引用以**声明它的文件所在目录**为基准（入口清单就是 `.yscene` 自己，片段就是片段自己），
允许 `./x.svg`、`../shared/x.svg` 形式，绝对路径和越出项目根的路径直接判错；越出场景目录但仍在项目内只警告。
`.yscene` 与 JSON 片段一律是 **JSONC**：允许行注释、块注释和尾逗号，两者语法不分开。

```text
visualizations/architecture/
├── architecture.yscene      # 入口清单（骨架 + $include）
├── parts/*.json             # 可选：按集合拆分的场景片段
├── modules/*.svg            # 图形模块（一格一文件）
└── details/*.md             # Inspector 展开的说明文档
```

## 3. 清单结构

顶层字段固定为 `type` / `schemaVersion` / `scene` / `modules` / `instances` / `groups?` / `edges?` / `interactions?`，
**所有对象都是严格模式**：`position` 写成 `positions` 会立刻报 `schema.unknown-field`，不会静默忽略。

```jsonc
{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "architecture", "title": "系统架构", "layout": { "mode": "manual" } },
  "modules": [
    { "id": "backend", "src": "./modules/backend.svg", "viewBox": "0 0 480 260", "title": "服务层",
      "ports": { "api": { "x": 0, "y": 130, "side": "left" } } }
  ],
  "instances": [
    { "id": "backend-main", "module": "backend", "position": { "x": 620, "y": 0 },
      "size": { "width": 480, "height": 260 }, "z": 0 }
  ],
  "groups": [
    { "id": "server-side", "title": "服务端", "instances": ["backend-main", "db-main"] }
  ],
  "edges": [
    { "id": "e1", "from": { "instance": "gateway-main", "port": "api" },
      "to": { "instance": "backend-main", "port": "api" }, "label": "gRPC", "routing": "orthogonal" },
    { "id": "e2", "from": { "instance": "backend-main", "port": "api" },
      "to": { "scene": "./flow.yscene", "title": "一次调用的时序" } }
  ],
  "interactions": [
    { "target": { "instance": "backend-main", "element": "api-service" },
      "event": "click", "action": "open-inspector", "payload": { "document": "./details/backend.md" } }
  ]
}
```

字段要点：

- `id`：`[A-Za-z0-9][A-Za-z0-9._:-]*`，保证可以直接进 DOM/CSS 选择器。
- `scene.layout.mode`：`manual`（缺省，`position` 说了算）或 `auto`（渲染侧用 ELK 分层重排，见 §5）。
  `auto` 可带 `direction`（`right` / `down`，缺省 `right`）与 `nodeNodeSpacing`（缺省 120）。
- `modules[].viewBox`：可选；写端口时建议声明，作为作者画端口用的坐标基准。模块实际出图后，
  绘制层以生成 SVG 根节点自己的 `viewBox` / 固有尺寸为准，再把作者端口从声明坐标系映射过去。
- `modules[].type`：`svg` | `text` | `mermaid`，可省略，缺省按 `src` 后缀推断（`.svg` / `.md .markdown .txt` / `.mmd .mermaid`）。
  后缀认不出又没写 `type` 会出 `module.type.unsupported` 警告。
- `ports`：**模块声明 viewBox 的局部坐标**（未声明时使用模块实际出图 viewBox）。`side` 可省略，缺省时按端口在 viewBox 里的位置推断（`scene.geometry.ts:inferPortSide`）。
- `instances[].size`：可省略，优先级为 显式尺寸 → 模块 viewBox → SVG 根节点 width/height → 占位盒（并出 `instance.size.placeholder` 警告）。
- `groups[]`：只写 `instances` 成员，**框由 Workbench 按成员包围盒外扩算出，作者不写坐标**。
  一个实例属于第一个命中的分组，重叠只警告（`group.instance.overlap`）；成员引用不存在的实例报 `group.instance.missing`。
- `edges[].from` / `to`：端点两种写法——本场景端口 `{ "instance": …, "port": … }`，
  或跨场景出口桩 `{ "scene": "./other.yscene", "title": "可选展示名" }`。桩只有一端接在本场景，另一端不读目标文件。
- `edges[].routing`：`straight` | `orthogonal`（默认）。正交线只做起订线段 + 一个中线拐点，不做避障。
- `interactions[].target.element`：指向 SVG 里作者标注的 `data-element-id`，模块加载后按实例校验是否存在。

## 4. `$include`：把长清单拆成片段

场景变大后一份 `.yscene` 会长到 Agent 改一处要读整文件。`$include` 把集合分片到 `parts/*.json`，
展开完仍是同一个场景对象——**校验、出图、执行动作都不需要再回头读片段**。

| 规则 | 说明 |
| --- | --- |
| 只在集合数组里 | 仅 `modules` / `instances` / `groups` / `edges` / `interactions` 的元素位置合法，出现在别处判 `scene.include.invalid-position` |
| 只做数组拼接 | 片段根节点必须是数组，按声明位置整段插入；不做对象合并，`{ "$include": …, "id": … }` 判 `scene.include.mixed-keys` |
| 路径相对声明文件 | 片段里的 `../modules/x.svg` 相对 `parts/` 折算，整段搬动不用改内容 |
| 可嵌套，上限 8 层 | 片段里再 `$include` 合法；超过判 `scene.include.depth-exceeded` |
| 循环按递归栈判 | 同一片段被不同父级引用两次是合法的，只有当前展开链上再次出现才判 `scene.include.cycle` |
| 不越出项目根 | 绝对路径或越界引用判 `scene.include.invalid-path`；读不到 `scene.include.missing`，JSONC 语法坏 `scene.include.invalid-json`，根节点不是数组 `scene.include.expected-array` |

```jsonc
// architecture.yscene：骨架 + 分片，内联条目与片段条目可以混写
{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "architecture", "layout": { "mode": "manual" } },
  "modules": [{ "$include": "./parts/modules.json" }],
  "instances": [{ "id": "hero", "module": "renderer", "position": { "x": 0, "y": 0 } }, { "$include": "./parts/instances.json" }],
  "edges": [{ "$include": "./parts/edges.json" }],
  "interactions": [{ "$include": "./parts/interactions.json" }]
}
```

拼接顺序就是声明顺序；id 依旧全局唯一，重复照 `*.id.duplicate` 报错。
坏掉的片段只让它所属的那一段缺项，其余集合照常出图，见 §10。
来源信息（哪个片段、第几条）随展开结果一起交给校验层，诊断会写回片段文件而不是入口。

## 5. 三套坐标

| 坐标系 | 归属 | 说明 |
| --- | --- | --- |
| SVG 局部 | 模块作者 | 作者声明 `viewBox` 的坐标；端口先在这里写，出图后再映射到实际内容 viewBox |
| Scene | 场景清单 | `localToScenePoint()` 按实例位置与显示尺寸缩放平移 |
| Viewport | Workbench | 由既有 `ZoomPanViewport` 负责缩放/拖拽，场景不掺和 |

连线由 Workbench 在 Scene 层统一绘制（不要求 AI 在两个 SVG 里各画半条线）：正交折点做圆角、
两端各向内收口，箭头停在端口外沿不压模块边框；端口按「实例 + 端口」画一枚空心圆点作为落点标记，
叠在模块之上；标签锚在**最长直线段**的中点，永远横排、带一枚**实心**小胶囊底衬，并且单独成层画在**连线、模块与端口圆点之上**——
连线很短、胶囊很长时，端口圆点与模块边框也不许从文字上穿过。
每条线另有一条透明粗命中线（`data-scene-edge`）负责悬停与点击，其余绘制层都不遮挡模块自己的交互。
**同一线段上的多枚标签沿法线对称错开**（间距 = 胶囊高 + 6）：同一对端口之间的平行连线锚点重合，不错开就叠成糊字；
沿轴距离超过 120 的标签算两簇，各自保持原位。
分组带单独铺在最底层（整层不吃指针事件，不会挡住模块自己的交互）：框由成员实例的最终显示盒并集外扩算出，
标题落在左上角，关联高亮时不相干的分组跟着变暗。
实例位置或模块尺寸变化时，`composeScene()` 重算所有连线几何。

### 5.1 自动布局（`scene.layout.mode = "auto"`）

交给 ELK 的只有节点尺寸、分组归属与连线的先后关系：分组作为容器一起参与分层，
连线仍由 Workbench 按端口坐标自己画（`elk.edgeRouting: NONE`），所以**连线质量与布局引擎无关**。
`position` 因此依旧必填——布局完成前、模块还没加载、引擎不可用或计算失败时，画的就是作者写的那一份。
渲染侧等所有模块就绪（没有 loading 的实例）后才跑一次布局，只替换实例坐标，
分组带、连线、端口圆点、标签错开都在新坐标上重算。视口归属与复位规则见 §9：
你手动拖拽/缩放过的画面不会被布局抹掉，没动过的话落位后自动补一次铺满。
引擎失败只写一条 `layout.auto.failed`（warning）进诊断卡，绝不把场景降级成文本。

## 6. 校验三层

```text
JSON.parse  ->  scene.schema.ts (Zod)  ->  scene.semantic-validator.ts  ->  Scene Graph
  json.invalid     schema.*                edge./instance./interaction.…
```

- **结构层**：字段、类型、枚举、未知字段。
- **语义层**：跨对象关系与路径安全，一次返回多条诊断。
- **元素层**：模块 SVG 加载后，`validateInteractionElements()` 校验 `data-element-id` 是否真的存在。

常见诊断码：

| 级别 | 代码 | 含义 |
| --- | --- | --- |
| error | `json.invalid` / `schema.unknown-field` / `schema.version-unsupported` | 入口清单不可用 |
| error | `module.id.duplicate` / `instance.id.duplicate` / `edge.id.duplicate` | 同命名空间重复 id |
| error | `module.src.absolute` / `module.src.outside-project` | 资源路径越界 |
| error | `instance.module.missing` / `edge.*.instance.missing` / `edge.*.port.missing` | 引用不存在的对象 |
| error | `interaction.*.invalid` | 交互引用的路径不安全 |
| error | `scene.include.*` | `$include` 位置、语法、路径、深度或循环问题 |
| error | `edge.*.scene.invalid` / `group.instance.missing` | 出口桩路径不安全、分组引用不存在的实例 |
| warning | `module.src.outside-scene-dir` / `module.src.no-extension` / `module.type.unsupported` | 能跑但不规范 |
| warning | `instance.size.derived` / `edge.*.port.outside` / `edge.self-reference` / `edge.*.scene.not-yscene` / `group.instance.overlap` | 需要作者确认 |
| warning | `interaction.element.missing` | 交互指向的 SVG 元素不存在 |
| warning | `layout.auto.failed` | 自动布局引擎不可用或计算失败，按 `position` 出图 |

只有 error 会阻止出图；warning 照常渲染，在诊断卡里列出。

## 7. 交互动作

| 事件 | 动作 | 载荷 |
| --- | --- | --- |
| `hover` `click` `dblclick` `contextmenu` `focus` | `show-tooltip` | `text` |
| 同上 | `open-inspector` | `document`（项目内 md）或 `text`，`title?` |
| `click` `dblclick` `contextmenu` | `navigate-to` | `scene`（另一个 `.yscene`），`title?` |
| `click` `dblclick` `contextmenu` | `open-file` | `file` |
| 所有事件 | `highlight-related` | 空对象，高亮该实例及其直连对端 |

匹配规则：同一目标同一事件可挂多条交互，按声明顺序全部执行；
但**元素级声明优先于实例级兜底**——命中带 `element` 的交互时，实例级的同事件不再重复触发。
hover 以「实例 + 元素」为键去重，鼠标在同一元素内移动不会重复触发动作。
连线本身不需要声明：Workbench 内置悬停加粗与点击高亮（点亮这一条和它两端模块，再点一次取消），
与 `highlight-related` 的实例级高亮互斥。
跨场景出口桩的末端胶囊自带点击跳转（打开那个 `.yscene`，返回即回到本场景），不必再写一条 `interactions`；
`navigate-to` 留给「点模块跳去另一个场景」这种与连线无关的入口。

## 8. 模块内容（svg / text / mermaid）

`modules[].type` 决定走哪条加载管线，注册表在 `src/core/renderer/pages/code/scene/module/loaders.ts`：
三条管线最终都产出同一份可绘制资产（`innerMarkup` + viewBox + hash + 尺寸），**绘制层不认识模块类型**。
新增一种类型只需在这里登记一条，场景引擎和渲染层都不用改。

### svg

模块文本先过 `sanitizeSceneSvgMarkup()`（复用 Mermaid 的白名单：元素、属性、`url(#…)`、CSS 文本四道筛），
再做两件事：

1. 丢弃 `<style>` 块——id 会被命名空间化，类名不会，留着必然跨模块污染；
2. `xlink:href` 归一成 SVG2 的 `href`。

随后 `namespaceSvgRoot()` 给模块内所有 `id` 加 `InstanceId__` 前缀，并同步改写 `url(#…)` / `#…` 引用，
所以多个模块可以放心地都叫 `accentGrad`。硬上限：单模块 2 MB、8000 个元素，超限按模块错误处理。

### text

`.md` / `.markdown` / `.txt` 生成一张卡片，解析适合场景格子的 Markdown 子集：标题、无序 / 有序列表、引用、
粗体、斜体、行内代码、链接文字和围栏代码块。目标是让画布上的说明卡仍读得出层级；表格、图片、交互式文档
等复杂排版仍交给代码页的 Markdown 视图。按实例声明宽度（没声明则 320）贪心换行，
中日韩按整宽、其余按半宽估字宽，长到一行放不下的 token（路径、哈希）按字符硬切，正文最多 240 行。
文本模块的实际 `viewBox` 由内容高度算出；清单声明的 `viewBox` 只给端口做坐标基准，不再负责裁掉卡片底部。

### mermaid

复用代码页那套 Mermaid 管线（`securityLevel: 'strict'` + 自带 SVG 消毒），所以这一格的观感与
Markdown 文档里的图一致，**深浅主题切换会自动重渲染**。Mermaid 输出自己的根 `viewBox`，绘制层以这份实际
viewBox 为准，清单声明的 `viewBox` 只用来换算作者端口，避免机器生成内容被声明尺寸裁掉。
Mermaid 的 `<style>` 是被保留样式块的唯一例外：
它的选择器锚在根 `<svg id>` 上，加载时把这个 id 记成 `styleScopeId`，绘制层挂到承载 `innerMarkup` 的
嵌套 `<svg>` 上，样式就只作用于这一格。源文件直接写 DSL，也容忍外面包一层 ` ```mermaid ` 围栏。

### 通用

`text` / `mermaid` 模块若写端口，建议显式写 `viewBox`：这能让加载中也有稳定槽位，并让作者端口不必跟着生成图尺寸漂移。
不写时端口会在模块出图后按实际 `viewBox` 换算；加载完成前这一格的连线会先隐藏。
主题适配建议用内联 `style="fill:var(--color-card-foreground)"` 引用 Workbench 的 token，
深浅两套主题都能跟着变；示例模块就是这么写的。

## 9. 加载与增量更新

- 清单走代码页已有的文本读取链路，`.yscene` 的 `previewKind` 是 `yscene`。
- 模块源文件（svg / text / mermaid 都一样）走 `readProjectFile`，路径限制由主进程保证。
- `useSceneModules` 以**实例**为粒度加载：内容 hash 未变则复用原对象，DOM 不重绘。
  hash 取的是**管线产出**而不是源文本，因此切换深浅主题会让 mermaid 失配重渲染，而 svg / text 仍复用旧对象。
- 依赖关系统一由 `collectSceneResources(graph, …)` 出口描述：一次给出带类别的资源清单（`path` / `kind` / `declaredBy`），
  资源身份是 `(kind, path)`——同一文件被不同片段引用两次会合并成一条但保留全部来源，同一文件的不同类别则是多条记录。
  **统一的是依赖定义，不是变更后的处理方式**，各消费者仍按类别保留原有增量策略：

| kind | 谁在用 | 文件变化后 |
| --- | --- | --- |
| `include` | Viewer 的片段监听 | 重新展开 `$include` 并整体校验，视口状态保留 |
| `module` | `useSceneModules` | 只重读引用该 SVG 的实例，hash 未变则不动 DOM |
| `inspector-document` | Inspector | 正打开该文档时原地刷新内容；没打开就不注册监听 |
| `scene-target` | 仅收集 | 不触发当前场景重解析（将来可做「跳转目标已失效」标记） |
| `file-target` | 仅收集 | 同上，不新增没有消费者的 IPC 通知 |

- 监听按用途和路径去重，不用 Collector 的记录条数决定注册数量。
- 视口由 `ZoomPanViewport` 拥有，`resetKey` 只绑文件路径：换文件才复位；重载模块或内容变长会自动 refit，但拖动分栏/全屏改变视口尺寸**不会**重新 fit，只补中心位移，缩放比例与平移位置原样保留（要重新铺满点头部「适应窗口」）。

## 10. 失败处理

| 情况 | 表现 |
| --- | --- |
| A：入口清单解析失败 | 有上一次成功的场景 → 继续显示并弹「陈旧」toast；首次就失败 → 切到源码视图 + 诊断卡 |
| B：清单合法但某个模块缺失/损坏/出图失败 | 场景照常渲染，该格显示错误占位，与它相连的线自动隐藏，其余模块不受影响，同时 toast 列出受影响的模块路径 |

场景级失败统一走 toast，不在画布上方占一行横幅；toast 收起后可点头部诊断入口（三角图标）复查，同一份失败状态只提醒一次，修好又改坏会再提醒。

单模块失败**不会**把整个场景降级成文本。

## 11. 用 Agent 生成场景

推荐提示词要点：

1. 一个格子一个文件。**要手画的图形**写 SVG，内部坐标从 `0 0` 起；清单里的 `viewBox` 用于声明端口坐标系，
   手画 SVG 通常与实际根 `viewBox` 保持一致。**说明文字、状态图、时序图**直接指向 `.md` / `.mmd` 让 Workbench 出图（`modules[].type`），不用手搓。
2. 端口坐标写在清单里，不要画进 SVG；连接线永远不要画进 SVG。
3. 拿不准摆位就写 `"layout": { "mode": "auto" }`：先后关系由 `edges` 表达，间距由 `nodeNodeSpacing` 控制，
   但 `position` 仍要写一份合理的值——布局完成前和引擎不可用时画的就是它。
4. 分组只列成员、不写框坐标；一个实例只会被第一个命中的分组收走，想分开就换归属。
5. 跨场景关系写成出口桩端点（`{ "scene": "./flow.yscene", "title": "…" }`），不要把另一个场景的模块抄进本场景。
6. 需要可点击的小节时，给元素加 `data-element-id="…"`，再在 `interactions` 里引用。
7. 只用白名单 Action；不要在 SVG 里写 `<script>`、事件属性或外链。
8. 写完在 Workbench 里打开 `.yscene`，看诊断卡有没有 error/warning，按提示修文件。
