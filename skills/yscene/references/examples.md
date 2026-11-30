# YScene 示例

## 最小合法 manifest（`scene init` 模板同源）

```jsonc
{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "example-scene", "title": "示例场景", "layout": { "mode": "manual" } },
  "modules": [
    { "id": "box-a", "src": "assets/box-a.svg" },
    { "id": "box-b", "src": "assets/box-b.svg" }
  ],
  "instances": [
    { "id": "a", "module": "box-a", "position": { "x": 0, "y": 0 }, "size": { "width": 120, "height": 80 } },
    { "id": "b", "module": "box-b", "position": { "x": 260, "y": 0 }, "size": { "width": 120, "height": 80 } }
  ],
  "edges": []
}
```

> 模板里的 `assets/*.svg` 需要你自己放置（或先 `scene init` 再按 `resource.not-found` 提示补文件）。

## 带端口、连线与交互的完整示例

```jsonc
{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "pipeline", "title": "数据管道", "layout": { "mode": "manual" } },
  "modules": [
    {
      "id": "ingest",
      "src": "assets/ingest.svg",
      "viewBox": "0 0 160 90",
      "ports": { "out": { "x": 160, "y": 45 } },
      "title": "接入层"
    },
    {
      "id": "worker",
      "src": "assets/worker.svg",
      "viewBox": "0 0 160 90",
      "ports": {
        "in": { "x": 0, "y": 45, "side": "left" },
        "out": { "x": 160, "y": 45, "side": "right" }
      }
    }
  ],
  "instances": [
    { "id": "i1", "module": "ingest", "position": { "x": 0, "y": 0 } },
    { "id": "w1", "module": "worker", "position": { "x": 280, "y": 0 }, "z": 1 }
  ],
  "edges": [
    { "id": "e1", "from": { "instance": "i1", "port": "out" }, "to": { "instance": "w1", "port": "in" }, "label": "批次", "routing": "orthogonal" }
  ],
  "interactions": [
    {
      "target": { "instance": "w1" },
      "event": "hover",
      "action": "show-tooltip",
      "payload": { "text": "无状态 worker，横向扩容" }
    },
    {
      "target": { "instance": "w1", "element": "retry-badge" },
      "event": "click",
      "action": "open-inspector",
      "payload": { "document": "docs/worker-retry.md", "title": "重试策略" }
    },
    {
      "target": { "instance": "i1" },
      "event": "dblclick",
      "action": "navigate-to",
      "payload": { "scene": "scenes/ingest-detail.yscene", "title": "接入层细节" }
    }
  ]
}
```

要点：

- 端口未写 `side` 时按 viewBox 边缘自动推断；显式写 `side` 更稳。
- 端口圆点由 Workbench 统一绘制，**不要再画进模块 SVG**——两枚点会叠成「彩点 + 黑点」。
- 标签胶囊画在最顶层不会被遮挡，但线段净距要容得下胶囊：净距不够时标签会溢出到两侧模块上，此时拉开实例 `position`（`auto` 布局就调大 `nodeNodeSpacing`），而不是把端口挪出边框。
- 实例省略 `size` 时按模块 `viewBox` 铺开。
- `interactions[].target.element` 必须是模块 SVG 里真实存在的元素 id，否则得到 `interaction.element.missing` 警告。

## 自动布局 + 分组 + 非 SVG 模块 + 出口桩

```jsonc
{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "flow", "title": "派发链路", "layout": { "mode": "auto", "direction": "right", "nodeNodeSpacing": 160 } },
  "modules": [
    { "id": "dispatcher", "src": "assets/dispatcher.svg", "viewBox": "0 0 160 90", "ports": { "in": { "x": 0, "y": 45 }, "out": { "x": 160, "y": 45 } } },
    // type 可省略（按后缀推断）：说明文字交给 .md，状态图交给 .mmd，Workbench 负责出图
    { "id": "notes", "src": "notes/dispatch.md", "type": "text", "viewBox": "0 0 320 150", "ports": { "out": { "x": 320, "y": 75 } } },
    { "id": "state", "src": "diagrams/dispatch.mmd", "type": "mermaid", "viewBox": "0 0 480 320", "ports": { "in": { "x": 0, "y": 160 }, "out": { "x": 480, "y": 160 } } }
  ],
  "instances": [
    { "id": "d", "module": "dispatcher", "position": { "x": 0, "y": 0 } },
    { "id": "n", "module": "notes", "position": { "x": 0, "y": 260 } },
    { "id": "s", "module": "state", "position": { "x": 620, "y": 0 } }
  ],
  // 分组只列成员，框由 Workbench 按成员包围盒算
  "groups": [{ "id": "plan", "title": "计划", "instances": ["d", "n"] }],
  "edges": [
    { "id": "e1", "from": { "instance": "n", "port": "out" }, "to": { "instance": "d", "port": "in" } },
    { "id": "e2", "from": { "instance": "d", "port": "out" }, "to": { "instance": "s", "port": "in" } },
    // 跨场景出口桩：另一端写成 { scene } 即指向另一个 .yscene，点击胶囊直接跳转
    { "id": "e3", "from": { "instance": "s", "port": "in" }, "to": { "scene": "scenes/sequence.yscene", "title": "调用时序" } }
  ]
}
```

要点：

- `mode: "auto"` 下 `position` 依然必填：模块没加载完、ELK 不可用或计算失败时画的就是它（失败会留一条 `layout.auto.failed` 警告）。
- 分层顺序由 `edges` 决定，不是由坐标决定；想换先后就改连线方向。
- text / mermaid 模块的 `viewBox` 是端口坐标系：声明后加载中也有稳定换算基准；不声明时端口会在模块出图后按实际 `viewBox` 换算，加载完成前连线先隐藏。
- text 模块支持适合画布阅读的 Markdown 子集：标题、列表、引用、粗体、斜体、行内代码、链接文字和围栏代码块。
- 一个实例只会被第一个命中的分组收走，其余分组报 `group.instance.overlap`。

## 用 $include 拆分大场景

入口 `scenes/main.yscene`：

```jsonc
{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "main", "title": "总览", "layout": { "mode": "manual" } },
  "modules": [
    { "$include": "fragments/modules.jsonc" }
  ],
  "instances": [
    { "$include": "fragments/instances.jsonc" }
  ],
  "edges": [
    { "$include": "fragments/edges.jsonc" }
  ]
}
```

片段 `scenes/fragments/modules.jsonc` 是**数组**：

```jsonc
[
  { "id": "box-a", "src": "box-a.svg" }
]
```

片段内 `src` 以片段所在目录为基准（这里是 `scenes/fragments/box-a.svg`）。展开后仍是单一清单参与校验，`validate` 会把错误指回具体片段。
