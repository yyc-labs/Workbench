# Windows 注册表写入约定

本文件约束应用对 Windows 注册表（以及 `HKCU\Environment` 这类等价用户配置）的写入行为。
新增或修改任何写注册表的代码前先读一遍，验收清单在文末。

## 1. 文件关联

### 1.1 只登记「打开方式」候选，不抢默认双击

安装器 `electron-builder.yml` 的 `fileAssociations` 只允许出现**应用自身定位为编辑器/查看器、
且系统里没有原生双击行为**的类型：

| 允许进安装器 | 原因 |
| --- | --- |
| `md` `markdown` `mdx` `mdc` | 应用定位是 Markdown 文档编辑器 |
| `yscene` | 应用自有格式，没有其它程序能打开 |

其余类型（`txt` `json` `css` `ts` `go` `html` `png` `pdf` `ps1` `bat` …）**一律不得进安装器**。
它们在系统里已有原生双击行为（记事本、浏览器、查看器、直接运行），写进安装器就是改写用户
既有习惯。这类类型由主进程启动时通过 `OpenWithProgids` 登记为「打开方式」候选，双击行为不变。

清单的唯一来源是 `src/core/electron/main/file-preview/fileAssociationRepair.ts` 的
`OPEN_WITH_ONLY_EXTENSIONS`；`INSTALLER_DEFAULT_EXTENSIONS` 必须与 `electron-builder.yml` 保持一致。

### 1.2 ProgID 必须带应用命名空间

`electron-builder` 直接把 `fileAssociations.name` 当 ProgID 写进注册表。任何没有命名空间的
通用名（`Text File`、`Config File`、`Markdown Document`、`Source Code`、`Stylesheet`）都会和
其它应用的同名 ProgID 互相覆盖：

- 后安装的应用覆盖前一个的 `shell\open\command`
- 卸载任意一方会把另一方的关联一起删掉

统一使用 `yyc.workbench.*` 前缀。历史上的通用名与 `Workbench.*` 前缀只作为清理对象存在
（见 `script/installer/cleanup-file-associations.ps1`），不再写入。

### 1.3 每次启动都写注册表是不允许的

`ensureFileAssociations` 把已写入状态记在 `userData/file-associations.v1.json`：

- 历史修复（还原被抢的默认关联）按 app 版本只跑一次
- 「打开方式」候选在**版本变化、** exe 路径 / 后缀清单 / ProgID 前缀变化时重写
- 清单缩小后残留的 `OpenWithProgids` 值会被摘掉

> **为什么“版本变化”也算必须重注册**：安装器不是“覆盖”，而是
> **先跑旧版卸载器再安装**（`node_modules/app-builder-lib/templates/nsis/include/installSection.nsh`
> 里的 `!insertmacro uninstallOldVersion`）。旧卸载器会把运行时写的 ProgID 与
> `OpenWithProgids` 全删掉，而安装器本身只负责它自己那 5 个文档类型。
> 如果只按“exe 路径 / 后缀清单变没变”判断，升级后那 73 个“打开方式”候选就永久丢了。
> 因此每次版本变化都重注册一次（仍只 1 次 `.reg` 导入）。

早期实现是每次启动对 36 个后缀各跑 2 次 `reg.exe`（约 72 个进程），既慢又把 dev 环境也污染了。
现在**dev 环境完全不碰注册表**（`app.isPackaged` 判断在 `main/index.ts`）。

### 1.4 写入的必须能删掉

运行时写入的键卸载器不认识，必须显式清理：

- `script/installer/cleanup-file-associations.ps1`：维护 / 卸载共用的清理脚本
- `script/installer/uninstaller.nsh`：`customUnInstall` 里以 `-Uninstall` 调用它
- 脚本**只能**删除能证明属于本应用的键：ProgID 以 `yyc.workbench.` 开头，或是历史名字且
  `shell\open\command` 指向 `Workbench.exe`
- 删除 ProgID 之**前**必须先处理 `.ext` 的 `(默认)` 值，否则会留下指向已删除 ProgID 的悬空关联
- 维护模式保留安装器注册的默认关联（`md` / `markdown` / `mdx` / `mdc` / `yscene`）；
  **保留的是「`(默认)` 值 + ProgID 键」整套**——只护默认值不护 ProgID，`.md` 会变成指向已删键的
  悬空关联，图标回落、双击报错（1.0.90 实际踩坑：装完图标正常，启动一次维护后被 Typora 接管）。
  清单在脚本的 `$KeepMaintenanceProgIds`，必须与 `electron-builder.yml` 的 `fileAssociations[].name` 一致；
  **卸载模式必须一并清掉它们**，否则卸载后双击 `.md` 会指向已删除的 ProgID 而报错
- 卸载时还要删掉 `file-associations.v1.json`（`-ManifestPath` 参数）：安装器是先卸载再安装，
  清单如果留着，新版本会误以为注册表仍然完整（同版本修复安装就会漏注册）

脚本必须是 **UTF-8 with BOM**：卸载时由 `powershell.exe`（5.1）执行，无 BOM 会把中文注释
按 ANSI 解码导致解析失败。

### 1.5 ProgID 必须带类型图标

这些后缀在系统里常常**没有默认程序**，Windows 会把「打开方式」里最近用过的程序预选成默认；用户点
「始终」后本应用就是真正的默认打开方式，此时 ProgID 的 `DefaultIcon` 就是文件在资源管理器里的图标。
所以：

- 每个 `yyc.workbench.preview.<ext>` ProgID 都要写类型专属 `DefaultIcon`，指向
  `resources\icon\file-types\<族>.ico`（靠 `extraResources: icon → icon` 落地）
- 图标文件不存在时**才**允许回退 `"<exe>",0`；指向一个空路径比回退应用图标更糟（一片空白页）
- 图标由 `script/file-type-icons/build.mjs` 生成，族从 `renderer/lib/fileIcon.ts` 派生，
  不新增第二张「后缀 → 图标」表；美术规则与回滚方式见
  `docs/development/plans/2026-12-05-windows-file-type-icons-plan.md`
- `md` / `yscene` 两族例外：图标是设计稿定稿的 `icon/file-types/src/<族>.ico`，脚本只按档位搬运，
  改这两张图要替换 `src` 里的原稿再重跑脚本（直接改产物会被覆盖）
- 安装器注册的 5 个默认类型走 `electron-builder.yml` 的 `fileAssociations[].icon`，路径写错不会报错，
  只会静默退回 exe 图标

## 2. 环境变量（`HKCU\Environment`）

- 只写 `windows-env.ts` 中 `FIELD_TO_ENV` 列出的变量。
- **不得删除**不当前托管的变量。历史实现维护了一份 `ALL_KNOWN_ENV_NAMES`，把"曾经托管过"的
  变量无条件 `SetEnvironmentVariable(name, $null, 'User')`；注册表里无法区分"应用写的"和
  "用户自己设的"，`CLAUDE_CODE_EFFORT_LEVEL` 就是这样被静默抹掉的。宁可留下一个陈旧变量，
  也不要删用户配置。
- 写入的 `ANTHROPIC_*` 等变量是给外部 CLI 消费的明文投影，无法加密；这是该功能固有的暴露面。
  新增此类全局变量前必须确认没有更小的作用域方案（例如只注入被拉起的子进程）。
- `Path` 不允许由应用改写。

## 3. 密钥存储

- 密钥的落盘形态是**加密后的密文**，明文只存在于内存与渲染层展示。
- 密文就写在 `config.json` 自己的 `secretVault` 字段里（逻辑键 → `v1:` 密文），不另开密钥库文件。
  这是硬约束：`config.json` 是 dev 构建与安装版**共用**的那一份，独立密钥库文件曾经让两边
  各自加密、互相解不开，表现为“跑完 dev 密钥就用不了了”。
- 加密实现是 `secret-vault.ts` 的 AES-256-GCM，密钥由「本机（Windows `MachineGuid`）+ 本用户」派生。
  等价的安全边界是“本机同用户进程都能解”，与 DPAPI 用户级一致；换机器 / 换用户解不开，
  此时不静默丢数据，只提示重填。
- **不要再用 Electron `safeStorage` 存密钥**：实测同一台机器、同一个 Windows 用户下，
  safeStorage 的密文只有写出它的那个可执行体解得开（dev 的 `electron.exe` 与安装版
  `Workbench.exe` 互相解不开），跨构建共用必然失效。`secret-store.ts` 已降级为**存量迁移来源**，
  只在启动时读一次，把还能解开的旧密文升级进 `secretVault`。
- config.json 的密钥字段由 `config.ts` 的序列化钩子（`sanitizeConfigSecrets`）在写盘前加密进
  `secretVault`，字段本身清空。
- 密钥键必须用**稳定身份**（provider id / profile id），不能用数组下标——数组重排会把 A 的
  密钥套到 B 上。
- 加密或写盘失败时**退回原文，绝不丢弃密钥**；顺序永远是先加密、再清字段。
- 启动时 `hydrateConfigSecrets` 回填，优先级：`secretVault` → 旧 safeStorage 库 → config.json 里的历史明文。
- 密文槽位是 merge 语义（槽位消失也保留密文），所以**用户主动清空的字段要显式从槽位里删除**
  （`collectClearedSecretKeys`），否则下次启动会被回填，表现就是“密钥删不掉”。
  判定很保守：只有“容器（provider / profile / scope / agentHooks）还在、但值空了”才算用户清空；
  并且配置刚经历过损坏恢复（`configRecovery`）时不做删除，避免一次抹掉所有密钥；
  还有密文解不开时也不删（见下方 `secretsHydrated`）。
- 新增密钥字段必须同时更新 `config-secrets.ts` 的 `collectConfigSecrets` / `collectClearedSecretKeys`
  / `applyConfigSecrets` / `scrubConfigSecrets` 四处，否则会以明文落盘或无法清除。
  当前覆盖的密钥位置：

  | 配置位置 | 密钥键 |
  | --- | --- |
  | `aiCommit.apiKey` | `aiCommit.apiKey` |
  | `aiCommit.profiles[].apiKey` | `aiCommit.profile.<id>.apiKey` |
  | `codexProviderApiKeys.<scope>.<provider>` | `codex.<scope>.<provider>` |
  | `codexSettingsSnapshots.<scope>.providerApiKeys.<provider>` | `codex.snapshot.<scope>.<provider>` |
  | `codexGatewayBindings.<scope>.directSnapshot.providerApiKeys.<provider>` | `codex.binding.<scope>.<provider>` |
  | `aiGateway.providers[].apiKey` | `aiGateway.provider.<id>.apiKey` |
  | `aiGateway.clientBindings.claude.backup.claudeConfig.anthropicAuthToken` | `aiGateway.claudeBackup.anthropicAuthToken` |
  | `aiGateway.clientBindings.claude.backup.codexSnapshot.providerApiKeys.<provider>` | `aiGateway.codexBackup.<provider>.apiKey` |
  | `claudeRuntimeProfiles[].config.anthropicAuthToken` | `claudeRuntimeProfile.<id>.anthropicAuthToken` |
  | `claudeRuntimeProfiles[].gateway.directConfig.anthropicAuthToken` | `claudeRuntimeProfile.<id>.gatewayDirectToken` |
  | `localAgent.models[].apiKey` | `localAgent.model.<id>.apiKey` |
  | `agentHooks.token` | `agentHooks.gateway.token` |
  | `agentHooks.transcriptImport.token` | `agentHooks.transcriptImport.token` |
  | `agentHooks.feishu.appSecret` | `agentHooks.feishu.appSecret` |

- **迁移是手动触发的，不在启动时自动跑**：设置 → 数据与缓存 → 「加密明文密钥」。
  背景：启动流程只读不写，静默改写用户的配置文件不合适。
  - 状态：`getPlaintextSecretMigrationInfo()` → `{ pendingCount, encryptionAvailable }`
  - 执行：`migratePlaintextConfigSecrets()` → `{ migrated, remainingCount, encryptionAvailable }`
  - IPC：`PLAINTEXT_SECRET_MIGRATION_GET` / `PLAINTEXT_SECRET_MIGRATION_RUN`（已存在时重复点 = 0 条，写盘后才会返回）
  - 加密不可用时按钮置灰并提示，不会静默失败（当前 AES 方案恒可用，该分支只留给旧版遗留数据）
  - 例外：正常的“下一次配置保存”依然会把当时的明文密钥自动加密（这是写盘路径的固有行为），
    手动入口只解决“不保存就永远不加密”的遗留数据

- **密钥恢复（一键按钮）**：设置 → 数据与缓存 → 「一键恢复密钥」。
  背景：safeStorage 时代的密文与写出它的可执行体绑定，换过安装路径 / 用另一个构建跑过，
  老密文就没人解得开，用户只能一条条重填。历史快照（每日快照 / `.bak` / `local-agent.backup-*`）
  里这些密钥还是明文，是唯一还能救回来的来源。
  - 状态：`getSecretRecoveryInfo()` → `{ recoverableCount, lockedCount, sources }`
  - 执行：`recoverSecretsFromBackups()` → `{ ok, recovered, lockedCount, sources }`
  - IPC：`SECRET_RECOVERY_GET` / `SECRET_RECOVERY_RUN`
  - 筛选与挑值规则（`config/config-secret-recovery.ts`）：
    1. 只补 `collectClearedSecretKeys` 报告为“容器还在但值为空”的槽位；
    2. 同一键多份来源时取 mtime 最新的那份；
    3. 已有值一律不覆盖（宁可少恢复，也不要用一周前的旧 key 盖掉正在用的 key）；
    4. 不给已删除的 provider / profile 复活密钥；读不动的快照跳过，不中断整轮。
  - 永远解不回来的情况：密文由别的可执行体写入且历史快照已被清理 —— 此时 `lockedCount > 0`，
    UI 明确提示“只能重新填写”，不会假装恢复成功。

### 幂等性与失败语义

重复执行（每次启动、每次保存、升级安装）都必须收敛到同一状态，不得丢密钥：

| 环节 | 幂等保证 |
| --- | --- |
| `sanitizeConfigSecrets` | 明文没变的槽位沿用原密文（`persistedSecretVault` 记住上一份），不会每次保存都重加密 |
| `collectConfigSecrets` | 跳过空值与非字符串，不会把空值写进槽位 |
| `scrubConfigSecrets` | 纯函数且幂等（`scrub(scrub(x)) === scrub(x)`），不修改入参 |
| `hydrateConfigSecrets` | 槽位优先；只有缺失的才用旧库 / 历史明文补齐 |
| `migratePlaintextConfigSecrets` | 无明文直接返回（不写盘）；迁移后配置里已无明文，再点就是 0 条 |

失败回退顺序（宁可留原文，也不丢密钥）：

1. 加密失败 → 捕获后返回未清除的配置（明文落盘，但密钥还在）
2. 先加密、再清字段：任何时候中断都最多留下明文，不会“槽位没写成但字段已经清空”

三个防止误删的闸：

- `secretsHydrated`：本进程必须把槽位里的密文**全部**解开过，才允许按“空值 = 用户清空”删除。
  有解不开的密文（换机器 / 换用户 / 密文被改）时本次不删，只告警，避免误删。
- `configRecovery`：配置刚经历过损坏恢复时不删密钥。
- `secretVault` 只归主进程：`updateConfig` 无条件丢弃 renderer 回传的槽位，落后快照不会覆盖密文。
- **仍然无法加密的（已知遗留）**：`HKCU\Environment` 里的 `OPENAI_API_KEY` / `ANTHROPIC_*`
  要供外部 CLI 读明文；`aiRuntimeProfiles[].env` 是用户自定义的任意环境变量（不一定都是密钥），
  且需要在 UI 里原样展示，所以没有纳进加密范围。
- 其它独立密钥库（`doc-link-secrets.v1.json` / `doc-link-library` / `claude-runtime-secrets.v1.json`）
  仍是 safeStorage 实现，共享受限；跨构建共用是已知风险，改动时按上面第 3 节同样处理。

## 4. 验收清单

- [ ] `electron-builder.yml` 的 `fileAssociations` 只含允许的类型，ProgID 带 `yyc.workbench.` 前缀
- [ ] `INSTALLER_DEFAULT_EXTENSIONS` 与 `electron-builder.yml` 一致
- [ ] 新增的「打开方式」类型加进了 `OPEN_WITH_ONLY_EXTENSIONS`，且覆盖进安装器清单的情况不存在
- [ ] 新后缀在 `icon/file-types/manifest.json` 里有对应 ico（重跑生成脚本 +
      `test/electron/file-type-icons.test.mjs` 会同时校验派生一致、尺寸齐全、无孤儿文件）
- [ ] 写注册表的路径有对应的清理逻辑（卸载 / 清单缩小 / 改前缀）
- [ ] 维护模式没有删掉安装器的类型级 ProgID（`$KeepMaintenanceProgIds` 与 `fileAssociations[].name` 对齐）
- [ ] 卸载模式把安装器注册的默认关联也清掉了（不能只清维护模式）
- [ ] 版本变化会触发重注册（安装器会先跑旧版卸载器，注册表会被清空）
- [ ] 清除密钥能真正生效（加密库里有对应删除逻辑，不是只清 config.json）
- [ ] 重复执行不产生额外写入（`test/electron/secret-store.test.mjs` 验证相同值不重写、
      不可解密条目被跳过而不是拖垮整库）
- [ ] 没有做出"每次启动都跑一遍"的写法；一次性的修复有版本标记
- [ ] 没有删除非当前托管的环境变量
- [ ] 新增密钥字段已接入加密存储，`config.json` 里不再出现明文
- [ ] 相关纯逻辑补了单测（`test/electron/file-association-plan.test.mjs`、
      `test/electron/config-secrets.test.mjs`）