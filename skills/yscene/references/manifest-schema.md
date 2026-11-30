# YScene manifest 字段说明

状态：`diagnosticContractVersion: 1`。权威源是 `src/core/domain/yscene/schema.ts`，本文件由测试钉住同步。

## 顶层（strict）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `type` | `"workbench-yscene"` | 是 | 固定字面量 |
| `schemaVersion` | `1` | 是 | 当前唯一版本 |
| `scene` | object | 是 | `{ id, title?, layout: { mode: "manual"\|"auto", direction?, nodeNodeSpacing? } }`（layout 必填） |
| `modules` | array | 是 | ≥1 个模块定义 |
| `instances` | array | 是 | ≥1 个实例 |
| `groups` | array | 否 | 实例分组（框由成员包围盒算出，作者不写坐标） |
| `edges` | array | 否 | 连线 |
| `interactions` | array | 否 | 元素级交互 |

`id` 规则：`^[A-Za-z0-9][A-Za-z0-9._:-]*$`（DOM/CSS 安全字符集）。

`scene.layout.mode: "auto"` 时 `direction` ∈ `"right"|"down"`（缺省 `right`）、`nodeNodeSpacing` 为正数 ≤600（缺省 120）；
`position` 在两种模式下都必填，`auto` 下它只是布局完成前的回落摆位。

## modules[]（strict）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | id | 是 | 模块唯一标识 |
| `src` | string | 是 | 项目根相对路径；不得逃出场景目录 |
| `type` | `"svg"\|"text"\|"mermaid"` | 否 | 缺省按 `src` 后缀推断：`.svg` / `.md .markdown .txt` / `.mmd .mermaid`；认不出报 `module.type.unsupported` |
| `viewBox` | string | 否 | `"min-x min-y width height"` 四数；作为作者端口坐标系。text / mermaid 模块实际出图尺寸以生成 SVG 的 `viewBox` / 固有尺寸为准 |
| `ports` | record | 否 | 端口名 → `{ x, y, side? }`，side ∈ left/right/top/bottom |
| `title` | string | 否 | 展示标题 |

## instances[]（strict）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | id | 是 | 实例唯一标识 |
| `module` | id | 是 | 引用的模块 id（必须存在） |
| `position` | `{x,y}` | 是 | 场景坐标 |
| `size` | `{width,height}` | 否 | 正数；缺省按模块 viewBox/SVG 固有尺寸 |
| `z` | int | 否 | 层叠序 |

## groups[]（strict）

`{ id, title?, instances: [id, …] }`。成员实例必须存在（`group.instance.missing`）；
一个实例同时属于多个分组时只进第一个，其余报 `group.instance.overlap`。

## edges[]（strict）

`{ id, from: 端点, to: 端点, label?, routing?: "straight"|"orthogonal" }`。不允许自环（`edge.self-reference`）。

端点两种写法：

- 本场景端口：`{ "instance": "main", "port": "ipc" }`
- 跨场景出口桩：`{ "scene": "./other.yscene", "title": "可选展示名" }`（另一端必须是本场景端口；目标不是 `.yscene` 报 `edge.*.scene.not-yscene`）

## interactions[]（strict，action 与 payload 绑死）

`{ target: { instance, element? }, event, action, payload }`

| action | event 允许 | payload |
| --- | --- | --- |
| `show-tooltip` | hover/click/dblclick/contextmenu/focus | `{ text }` |
| `open-inspector` | 同上 | `{ document? , text?, title? }`（document/text 至少一个） |
| `navigate-to` | click/dblclick/contextmenu | `{ scene, title? }` |
| `highlight-related` | 任意 | `{}` |
| `open-file` | click/dblclick/contextmenu | `{ file }` |

## $include（文件组织）

数组位置（modules/instances/groups/edges/interactions）可写 `{"$include": "fragments/x.jsonc"}`，最多 8 层嵌套；只做拼接，不做对象合并。
