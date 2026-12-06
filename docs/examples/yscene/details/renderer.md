# 渲染层 Renderer

`src/core/renderer/` 是 Workbench 的应用层，负责把主进程能力组织成可操作的界面。

## 结构约束

- `App.tsx` 只做壳层与路由编排，不再承接全局监听器。
- 路由统一注册在 `app/appRoutes.tsx`：`App.tsx` 与路由目录都从 `APP_ROUTES` 派生，新增路由只需改这一处，并在 `catalog` 中声明目录信息（技术路由显式标记 `hidden`）。
- 全局状态以 `stores/appStore.ts` 为唯一入口，新状态以 `appStore.<feature>Slice.ts` 追加。
- `runtime/` 是 renderer 侧的编排层，不复制主进程的进程执行细节。
- `pages/<feature>/` 承载页面级组合，私有 hook 与 helper 留在同目录。

## 与场景的关系

场景里「渲染层 → 预加载」这条连线对应 `window.electronAPI` 的一次调用：
渲染层永远不 `import` 主进程实现，只依赖 preload 暴露的契约。

```text
renderer  ->  preload  ->  main/<domain>  ->  service / runner
```
