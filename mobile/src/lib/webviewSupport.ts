/** Chrome 99 以下（部分 Android WebView）不支持 CSS 级联层，@layer 里的规则会被整块丢弃。 */
export function supportsCascadeLayers(): boolean {
  const style = document.createElement('style')
  style.textContent = '@layer cl-probe-a, cl-probe-b; @layer cl-probe-b { #cl-probe { color: rgb(1, 2, 3); } } @layer cl-probe-a { #cl-probe { color: rgb(4, 5, 6); } }'
  const probe = document.createElement('div')
  probe.id = 'cl-probe'
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;visibility:hidden'
  document.head.append(style)
  document.body.append(probe)
  const supported = getComputedStyle(probe).color === 'rgb(1, 2, 3)'
  style.remove()
  probe.remove()
  return supported
}

let legacyCache: boolean | null = null

/** 老 WebView 连共享对话组件的 Tailwind 产物都加载不了，宿主据此切换到纯文本降级渲染。 */
export function isLegacyWebView(): boolean {
  if (legacyCache === null) legacyCache = !supportsCascadeLayers()
  return legacyCache
}
