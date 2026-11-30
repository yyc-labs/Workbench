# 主进程 Main

`src/core/electron/main/` 按 domain 拆分能力，`ipc/registerIpcHandlers.ts` 只做装配。

## 改动链路

新增一项系统能力时，按下面的顺序同步三侧契约：

1. `shared/` 类型与常量
2. `main/<domain>/` 服务实现
3. `main/ipc/register<X>IpcHandlers.ts`
4. `preload/invokeApi.<domain>.ts`（事件订阅进 `subscriptions.ts`）
5. renderer 的 store / hook / page

## 运行环境

- Windows 项目路径走 Windows native，WSL 项目路径走 WSL。
- 环境选择由 `ai-environment`、`runtime`、`runtimeEntrypoint`、`aiRuntimeProfiles` 推导，
  不新增硬编码启动路径。
- `tmux` 只是部分 provider 的实现细节，不是所有 Runtime 模式的前提。

> 双击本模块的「runner.ts 进程执行」一行，可以在 `flow.yscene`（一次调用的时序）与本场景之间来回跳转。
