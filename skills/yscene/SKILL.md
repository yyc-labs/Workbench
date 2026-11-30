# YScene 场景文件（Agent 向）

`.yscene` 是 Workbench 代码页渲染的声明式图场景文件（JSONC）：模块（SVG / 文本 / Mermaid）+ 实例布局 + 分组 + 连线 + 交互。

## 何时使用

- 需要产出/修改流程图、架构图、时序图等可交互矢量场景，且项目里已有 `.yscene` 文件时。
- 用户在 Workbench 中打开了 `.yscene` 文件并要求修改时。

## 操作步骤

1. 阅读协议与字段：`references/protocol.md`、`references/manifest-schema.md`。
2. 新建文件用模板起步：`yworkbench scene init <name>.yscene`（模板即 `references/examples.md` 的最小合法 manifest）。
3. 每次修改后必须校验：

   ```
   yworkbench scene validate <file>.yscene --json
   ```

4. 按 `results[].diagnostics[]` 逐条修复（code 含义见 `references/diagnostic-codes.md`），重复「改 → 校验」直到 `valid: true`。
5. 引用的模块文件（svg / text / mermaid）与交互文档必须真实存在（校验会报 `resource.not-found`）。

## 规则

- 不要凭记忆写字段：一切以 `references/manifest-schema.md` 为准；该文件按 `diagnosticContractVersion` 标注适用范围。
- 顶层输出信封：`ok`（命令是否执行成功）与 `valid`（校验是否通过）语义不同；非 0 退出同样只输出一个 JSON 对象。
- 退出码：0 通过 / 1 校验失败 / 2 用法错误 / 3 环境错误。
