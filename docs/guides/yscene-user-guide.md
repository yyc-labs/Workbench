# YScene 用户指南（人向）

`.yscene` 是 Workbench 的场景清单：声明式描述一组模块（SVG / 文本 / Mermaid）、实例布局、分组与连线交互，代码页打开后即时渲染。协议字段定义、诊断码表与示例的**规范源**在 `skills/yscene/references/`（Agent 与 `yworkbench scene docs` 读取同一份），本文只讲怎么上手用。

## 快速开始

1. 生成模板：

   ```
   yworkbench scene init demo/demo.yscene
   ```

2. 用代码页编辑器改场景：加 `instances`（引用模块）、摆 `layout`、连 `edges`、配 `interactions`。
3. 随手校验：

   ```
   yworkbench scene validate demo/demo.yscene --json
   ```

   或直接跑 `yworkbench scene docs diagnostic-codes` 查看每个诊断码的修法。
4. 校验通过后在 Workbench 代码页点开 `.yscene` 文件即可渲染；渲染视图同样展示文件级诊断（与 CLI 同一实现）。

## 摆位：手动与自动

- 缺省 `layout.mode: "manual"`，`instances[].position` 说了算。
- 写 `"auto"` 后渲染侧按连线关系分层重排（可配 `direction`、`nodeNodeSpacing`）：先按你写的坐标出一帧，模块加载齐了再整体落位；你手动拖拽或缩放过的画面不会被重排抹掉。
- `groups` 只列成员，框由 Workbench 按成员包围盒算出；自动布局下分组作为容器一起参与分层。
- 文本与 Mermaid 可以直接当模块用（`modules[].type` 指向 `.md` / `.mmd`），不用为一段说明文字手搓 SVG。
- 现成示例：`docs/examples/yscene/pipeline.yscene`（自动布局 + 分组 + 文本/Mermaid 模块 + 跨场景出口桩）。

## 组织方式：$include

大场景可按目录拆分，`$include` 引用片段文件；相对路径以**声明它的文件所在目录**为基准（入口清单就是场景目录，片段就是片段目录）。拆分规则与示例见 `skills/yscene/references/protocol.md` 与 `examples.md`。

## 校验语义要点

- **严格校验**：未知字段、类型不符都会报错，不留猜余地。
- **降级失败**：单个模块缺失/损坏时场景照常渲染，该模块显示占位错误，其余不受影响；入口清单坏了才整页降级。
- 常见错误模式：资源路径不存在（`resource.not-found`）、edge 端点拼错（`edge.from/to.*`）、片段引用逃出场景目录。逐码修法见 `diagnostic-codes.md`。

## 让 Agent 帮你写场景

给 Claude Code / Codex 装好 yscene skill（`yworkbench skill install yscene --agent claude`）后，Agent 会按 skill 指引走「改文件 → `scene validate --json` → 读诊断 → 修复」闭环；`yworkbench doctor` 可在改文件前后确认环境一致性。

## 深入阅读

| 内容 | 位置 |
|---|---|
| 协议叙述（声明式、include、失败降级） | `skills/yscene/references/protocol.md` |
| 字段表（schema 单源为 shared/domain 代码） | `skills/yscene/references/manifest-schema.md` |
| 诊断码全表 + 修法 | `skills/yscene/references/diagnostic-codes.md` |
| 可复制的最小/完整示例 | `skills/yscene/references/examples.md` |
