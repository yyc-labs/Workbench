/**
 * 访客页「窗口拖拽区」中和。
 *
 * 背景：ChatGPT 等站点在登录态会渲染一套自己的桌面 PWA 外壳（app-shell /
 * shell-header-controls），其中一条带 `-webkit-app-region: drag` 的标题栏。
 * 真实 PWA 里它是站点自己的窗口标题栏；但内嵌到本应用后，Electron 按宿主窗口
 * 解析这条规则——系统拖拽区的命中计算不看 z-index，于是顶部整条变成宿主窗口的
 * 拖拽区：点击被窗口拖动吞掉（页面收不到 click），双击触发窗口最大化。
 * 这解释了「只有 ChatGPT 左上角、登录态才有、DeepSeek 正常、全屏后正常」的现象。
 *
 * 内置浏览器的窗口拖动由面板自己的 header（useWindowDrag / startFloatDrag）负责，
 * 绝不能让访客网页声明的 drag 区劫持宿主窗口。这里用 user-origin CSS 把访客页里
 * 所有 `app-region: drag` 覆盖成 `no-drag`：user origin 不受页面 CSP 限制，
 * 导航后由 hookWebContents 重新注入。
 */

/** 注入到所有访客页的 CSS：中和网页自带的窗口拖拽区。 */
export const GUEST_APP_REGION_NEUTRALIZE_CSS = `*, *::before, *::after {
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
}`

/** 供测试/诊断：判断一段 CSS 是否覆盖了 app-region drag 中和。 */
export function isAppRegionNeutralizeCss(css: string): boolean {
  return css.includes('-webkit-app-region: no-drag') && css.includes('!important')
}
