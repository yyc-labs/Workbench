# YScene 诊断码表

状态：`diagnosticContractVersion: 1`。权威源是 `src/core/shared/yworkbenchContract.ts` 的 `YSCENE_DIAGNOSTIC_CODES`；本文件与它由测试保持同步。

`error` 使 `valid: false`；`warning` 仅提示。`schema.<x>` 由 Zod issue code 派生，`edge.from.*`/`edge.to.*` 按端点方位展开。

| code | 级别 | 含义 | 常见修法 |
| --- | --- | --- | --- |
| `json.invalid` | error | 入口或片段 JSON(C) 语法错误 | 按 message 里的行列修复逗号/引号/括号 |
| `schema.invalid` | error | 顶层结构不符合 v1 清单 | 对照 manifest-schema.md |
| `schema.unknown-field` | error | 对象里有多余字段（strict 模式） | 删掉拼错的键，注意 position/positions 这类复数误写 |
| `schema.<zodCode>` | error | 其它 Zod 结构问题（invalid_type、too_small…） | 按 message 的 path 定位字段 |
| `schema.version-unsupported` | error | type/schemaVersion 不受支持 | 固定 `"workbench-yscene"` + `1` |
| `scene.include.invalid-position` | error | `$include` 出现在不允许的位置 | include 只能作为五个集合（modules/instances/groups/edges/interactions）数组的元素 |
| `module.id.duplicate` / `instance.id.duplicate` / `edge.id.duplicate` | error | 集合内 id 重复 | 改 id，全局唯一更好读 |
| `module.src.absolute` | error | src 写了绝对路径 | 改为相对声明文件的相对路径 |
| `module.src.outside-project` | error | src 解析后逃出项目根 | 修正相对层级 |
| `module.src.outside-scene-dir` | warning | 资源不在场景自身目录内 | 把 SVG 移进场景目录或用场景内相对路径 |
| `module.src.no-extension` | warning | src 没有扩展名 | 补 `.svg` / `.md` / `.mmd` |
| `module.type.unsupported` | warning | 后缀推不出模块类型 | 显式写 `type`：`svg`、`text` 或 `mermaid` |
| `instance.module.missing` | error | 实例引用了不存在的模块 id | 对齐 modules[].id |
| `instance.size.derived` | warning | 无 size 且模块无 viewBox，按 SVG 自身尺寸 | 给模块补 viewBox 或给实例补 size |
| `instance.size.placeholder` | warning | 渲染时尺寸回退为占位 | 同上 |
| `edge.from.instance.missing` / `edge.to.instance.missing` | error | 连线端点实例不存在 | 检查 `from.instance`/`to.instance` |
| `edge.from.port.missing` / `edge.to.port.missing` | error | 端点引用的端口在模块中未声明 | 在 module.ports 补端口或改端点名 |
| `edge.from.port.outside` / `edge.to.port.outside` | warning | 端口坐标远离 viewBox | 校正端口 x/y |
| `edge.self-reference` | warning | 实例连到自己 | 通常是笔误，改另一端 |
| `edge.from.scene.invalid` / `edge.to.scene.invalid` | error | 出口桩的 `scene` 不是项目内相对路径 | 写成相对声明文件的 `./x.yscene` |
| `edge.from.scene.not-yscene` / `edge.to.scene.not-yscene` | warning | 出口桩指向的不是 `.yscene` | 指向场景文件，或改用 `open-file` 交互 |
| `edge.scene.anchor.missing` | error | 两端都写成出口桩，本场景没有落点 | 至少一端接本场景的 `instance` + `port` |
| `group.id.duplicate` | error | 分组 id 重复 | 改 `groups[].id` |
| `group.instance.missing` | error | 分组成员引用不存在的实例 | 对齐 `instances[].id` |
| `group.instance.overlap` | warning | 同一实例被两个分组同时圈住，两条带子会重叠 | 让实例只属于一组，或调整摆位 |
| `layout.auto.failed` | warning | `mode: "auto"` 的布局引擎未能给出坐标 | 检查连线拓扑是否成环；必要时回退 `mode: "manual"` |
| `interaction.instance.missing` | error | 交互目标实例不存在 | 对齐 instances[].id |
| `interaction.element.missing` | warning | 目标 element id 不在实例 SVG 内 | 用 SVG 里真实的 id |
| `interaction.document.invalid` | error | inspector document 不是项目相对路径 | 改为项目根相对路径 |
| `interaction.scene.invalid` | error | navigate 目标不是项目相对路径 | 同上 |
| `interaction.scene.not-yscene` | warning | 跳转目标不是 `.yscene` 文件 | 指向合法场景文件 |
| `interaction.file.invalid` | error | open-file 目标不是项目相对路径 | 同上 |
| `resource.not-found` | error | 引用的模块 SVG / 文档 / 场景 / 文件不存在 | 补文件或修路径（validate 独有，GUI 不落盘故不报） |
