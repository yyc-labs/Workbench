/**
 * 打包器（Vite / electron-vite）对 `?url` 后缀的处理：产出资源 URL 字符串。
 * 这里只是给共享包自己一份声明，宿主不需要再重复声明。
 */
declare module '*?url' {
  const url: string
  export default url
}
