/**
 * 应用显示名单一来源：渲染层标题栏/窗口标题、主进程托盘 tooltip、桌面通知 AppUserModelID
 * 都从这里取，避免改名时漏掉一处。（构建产物名 `yworkbench` 与 ProgID 命名空间是另外的约定，
 * 不跟随显示名。）
 */
export const APP_DISPLAY_NAME = 'Workbench'
