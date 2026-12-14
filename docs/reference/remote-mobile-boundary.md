# 移动端远程能力边界（LAN Remote 产品定位）

> 一句话规则：**电脑是唯一数据权威，手机是完整的远端操作端 + 一份可弃缓存。凡是会删除、覆盖、回滚电脑上权威数据的能力，一律不做。**
>
> 本文是产品定位裁决表，不是设计方案。涉及移动端/远程网关的新需求，先按本文归类，再谈实现。设计细节见 [`../todo/25-lan-remote.md`](../todo/25-lan-remote.md)、[`../todo/26-lan-remote-followup.md`](../todo/26-lan-remote-followup.md)、[`../todo/27-lan-remote-file-browse.md`](../todo/27-lan-remote-file-browse.md)（`docs/todo/` 属本地过程资料，不进仓库；本文结论不依赖它们的留存）。

## 0. 先纠正两个容易搞错的定位

1. **手机不是只读端。** `agent.create` / `agent.send` / `agent.steer` / `agent.cancel` / `agent.threads.archive`、`approval.respond` 都是真实写操作，手机上的行为与桌面等价，该有的操作都要能正常用。
2. **手机不拥有数据。** 会话、运行、消息、项目文件的权威来源是电脑磁盘（消息以 `messages.jsonl` 为事实来源，见 25 §02）；手机 SQLite 只是缓存。因此手机上的「清理」是缓存回收：`sqliteStore.clearThread / clearRun / clearAll / clearStreamState` 会同时失效 `sync_state` / `stream_state`，下次连上重新拉快照，电脑侧一行数据都不动。

真正被禁止的不是「操作」，而是**删除/覆盖/回滚权威数据**。

## 1. 三类划分（唯一裁决表）

| 类别 | 定义 | 结论 |
| --- | --- | --- |
| 第一类 | 不删除、不覆盖、不回滚电脑上的权威数据：只读、只新增、只推进已有流程 | **可以做，正常排期** |
| 第二类 | 会写/回滚磁盘上的项目文件（用户代码），或覆盖已有权威数据 | **不做** |
| 第三类 | 删除电脑上的会话/运行/文件，或提供任意 Shell | **永不做** |

只有第一类可以进入排期；第二、第三类不讨论、不预留、不开后门。

## 2. 第一类：可以做的能力（当前已知缺口）

以下都定性为第一类，属于"手机该有的行为还缺一块"，可以按优先级补：

| 能力 | 现状 | 说明 |
| --- | --- | --- |
| 模型选择 | ✅ 已连通 | `agent.models.list`（不下发凭据）+ `agent.create/send` 的 `modelId` |
| 新建会话选择 Agent | ✅ 已连通 | `agent.agents.list`（native / ACP 可用性）+ `agent.session.create` 的 `agentId`；手机记住上次选择，ACP 会话沿用电脑端保存的模式偏好 |
| 会话重命名 | ✅ 已连通 | `agent.threads.rename`（复用 `agent:send`，桌面 `thread-renamed` 事件回推） |
| 发送队列 | ✅ 已连通 | `agent.queue.list` / `remove` / `promote`（两个动作复用 `agent:cancel`）；列表可带排队项原始 `prompt`，手机「立即发送」= `agent.steer` 插进当前这一轮 + `agent.queue.remove` 撤回排队项（与桌面同一个动作，未新增协议方法） |
| 运行任务状态与日志 | ✅ 已连通（只读） | `project.tasks.status` + `project.tasks.output`（只给 8K 尾部，不流式） |
| Git 只读 | ✅ 已连通（只读） | `project.git.status`：分支/ahead-behind/变更文件列表；**不提供 diff 正文与任何写操作** |
| 系统面板 | ✅ 已连通 | `MePage` 的「这台电脑」块消费 `system.getStatus` |
| 会话内观感 | ✅ 已连通 | 压缩进度行 + 子 Agent 轨迹（`agent.subagent.transcript`，超 48K 不下发正文） |
| 系统通知 | ✅ 已连通 | `@capacitor/local-notifications`：审批请求与 run 终态后台推送，`MePage` 可开关 |
| 权限清单展示 | ✅ 已修 | `MePage` 已补 `project:files:read` |

共同点：读数据、推进已有 run、或只改手机侧展示。没有一项会删除或覆盖电脑上的权威数据。

两个已知的窄口径例外，都是为了让手机能走和桌面完全一样的通道，不新增能力：

- **排队项 `prompt` 随队列列表下发**：这是「立即发送」的唯一输入，不下发就只能另开一个方法或让手机自己维护 prompt 副本（都不做）。只给还没开始跑、且是纯文本的那一条（带图片/文件/上下文备注的排队项按桌面规矩只能排队），单条上限 8K 字符（与 `steerRun` 的插话上限一致）、总计 12K 字符（单帧预算），超出就只给标题；手机拿不到正文就不显示该入口。
- **插话成功后由手机追加一次 `agent.queue.remove`**：与桌面渲染层「插进当前这一轮后把队列项移出」同一顺序；先插话后撤回，插话被拒时排队项原样留在队列里，不会丢消息。

## 3. 第二类：不做的能力

| 能力 | 现有落点 | 为什么不做 |
| --- | --- | --- |
| 检查点恢复 | `previewLocalAgentCheckpoint` / `restoreLocalAgentCheckpoint` | 直接改写项目工作区文件 |
| 撤销本轮改动 | `undoLocalAgentRun` | 同上，属于回滚用户代码 |
| 远程文件写入 / 保存 | `project.files.*` | 文件访问永久只读 |
| 终端输入 / 接管已有 shell 会话 | `shell-pool`、26 号文档原 D4 | 窄屏无法表达"这段输入要执行什么"的确认语义 |
| 任何以手机为发起端的 git 写操作 | `git` 域、`ai-commit` | stash / reset / checkout / commit 都会动权威数据 |

不作为的理由：

1. **权威数据在电脑，确认语义在窄屏不成立。** 手机无法呈现"这一下会改哪些文件"的完整上下文。
2. **误触成本不对称。** 一次误触的恢复成本落在电脑端（用户在电脑上才发现代码被回滚了），收益远小于手机少点两下的便利。
3. **产品定位是"用手机推进 Agent 工作流"，不是"用手机当 IDE"。** 桌面已有的高危写能力不搬到手机。
4. **与 25 号设计稿非目标一致**（不做远程桌面、不做手机端 IDE、不做远程任意 Shell）。本文把这条从"v1 非目标"升级为长期规则。

## 4. 第三类：永不做

- **删除会话 / 删除单轮**：桌面 `deleteThread` / `deleteRun` 已被 `LOCAL_AGENT_DELETE_ENABLED = false` 全局停用，接口形状保留；**不开放远程删除入口，将来也不开放**。手机端只保留清洗本地缓存的语义。
- **任意 Shell / 端口转发 / 公网暴露**：不新增"执行一段命令"的远程方法；Relay / UPnP 在信任模型未重做前不启用。
- **"顺手删掉电脑数据"的隐式语义**：任何远程方法都不得以"清理""同步""对齐"的名义删除电脑侧的会话、运行或文件。

## 5. 落地约束（给实现者）

1. 新增远程方法必须显式声明属于第一类，并在 `packages/remote-protocol/src/methods.ts` 给出 scope；触碰权威数据 → 评审直接拒绝。
2. 高危审批保持现状：`permission-policy.ts` 对 `danger === true` 返回 `DESKTOP_CONFIRMATION_REQUIRED`，不因为"手机也能批"而放宽。
3. 手机本地清理路径必须继续同时失效游标（`clearThread / clearRun / clearAll / clearStreamState`），否则下次同步会留下永久空洞。
4. `project.files.*` 永久只读；`subscribe / unsubscribe` 只是"订阅视口"，不表达任何写意图。
5. `thread.deleted` / `run.deleted` 只作为缓存收敛的优化保留，不作为任何功能的前置依赖（权威列表 `agent.threads.list` 的 `complete: true` 对账已足够兜底）。
6. 手机是缓存：任何"手机侧数据看起来不对"的问题，优先怀疑缓存/游标，而不是要求电脑端删除数据来对齐。

## 6. Review 检查清单

新需求评审时逐条回答，任一为否即不做：

- [ ] 这个能力会删除、覆盖或回滚电脑上的权威数据吗？（会 → 第二/三类，停）
- [ ] 它需要手机端表达"不可逆操作"的确认语义吗？（需要 → 停）
- [ ] 它是否可以在失败时完全不影响电脑侧数据？（不能 → 停）
- [ ] 它是否只读、只新增、或只推进已有 run？（是 → 第一类，可排期）
- [ ] 新增方法与 scope 是否已在 `packages/remote-protocol` 声明并补测试？

## 7. 基线快照（2026-12 核对）

- 协议方法 32 个、事件 19 个、scope 9 个（`system:read`、`project:read`、`project:files:read`、`agent:read`、`transcript:read`、`agent:send`、`agent:cancel`、`approval:read`、`approval:respond`），均以 `packages/remote-protocol/src/{methods,events,scopes}.ts` 为准。
- 桌面网关：`src/core/electron/main/remote-gateway/`；协议包：`packages/remote-protocol/`；移动端：`mobile/`。
- 该快照只用于判断"某能力是否已有通道"，方法集变化时同步更新本节即可。

## 8. 变更流程

若确有必要做第二类能力：

1. 另立独立设计文档（含威胁模型、确认链路、回滚方案），不接受在既有文档里顺手加。
2. 必须由用户明确批准，并在本文第 3 节做修订记录，写清放宽的范围与理由。
3. 未获批准前，默认答案始终是"不做"。