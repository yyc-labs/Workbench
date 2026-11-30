# YScene 协议叙述

状态：`diagnosticContractVersion: 1`

## 定位

`.yscene` 文件用一份 JSONC 清单描述一个图场景：若干可复用的模块（SVG 文件）、这些模块的实例（位置/尺寸）、实例端口间的连线、以及元素级交互（提示、抽屉、跳转、高亮）。Workbench 代码页把它渲染成可缩放可交互的 SVG 画布。

## 设计原则

- **声明式**：文件只描述「是什么」。默认 `layout.mode: manual`，位置由作者显式给定；写 `"auto"` 时 Workbench 用分层布局重排节点，但 `position` 仍要填（布局完成前和引擎不可用时按它出图）。
- **文件组织与场景内容分离**：`$include` 只做数组拼接（modules/instances/groups/edges/interactions 五个挂载位置），片段内部相对路径以片段自己所在目录为基准；展开后交给校验器的对象里不再有任何 include。
- **严格校验**：所有对象 strict 模式，多写字段与写错字段名都会立刻报错；跨对象规则（ID 重复、引用缺失、路径越界）在校验层兜底。
- **失败降级**：入口清单坏掉时应用保留上一次可用场景；单个模块缺失/损坏只影响那一格的占位，不影响整图。
- **绘制分工**：模块 SVG 只画自己那一格的内容；连线、箭头、端口圆点、标签胶囊一律由 Workbench 画，层序固定为「分组带 → 连线 → 模块 → 端口圆点 → 标签」，标签永远在最顶，不会被任何元素压住。

## 资源引用

- `modules[].src` 指向项目内文件（项目根相对路径），不逃出场景目录；`modules[].type` 缺省按后缀推断：`.svg` → svg，`.md/.markdown/.txt` → text，`.mmd/.mermaid` → mermaid。后缀认不出又没写 `type` 会报 `module.type.unsupported`。
- `edges[].from` / `to` 可以只写本场景端口，也可以把一端写成跨场景出口桩 `{ "scene": "./other.yscene", "title": "…" }`——出口桩不要求目标场景的模块参与本场景布局。
- `interactions` 的 `document`/`scene`/`file` 指向项目内文档或场景，路径同样受目录归属约束。
- 资源文件存在性由 `yworkbench scene validate` 检查（报 `resource.not-found`），修改引用路径后必须重新校验。

## 校验闭环

```
编辑 .yscene → yworkbench scene validate <file> --json
→ 读 results[].diagnostics[]（code 见 diagnostic-codes.md）→ 修复 → valid: true
```
