/**
 * 全局滚轮轴向适配（挂载一次，覆盖所有横向滚动容器）：
 * 「优先垂直，其次水平」——从指针命中的元素往上找**最近的可滚动容器**：
 * - 它纵向可滚 → 完全不干预，滚轮照常垂直滚动；
 * - 它只有横向可滚（标签栏、胶囊行这类）→ 把纵向滚轮量转成横向滚动；
 * - 横向容器已滚到边界时不拦截，让页面继续接棒滚动。
 * 触控板已经给出横向主导增量时同样不干预（原生横向滚动本来就能用）。
 */

function scrollableOn(el: Element, axis: 'x' | 'y'): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  const style = window.getComputedStyle(el)
  const overflow = axis === 'x' ? style.overflowX : style.overflowY
  if (overflow !== 'auto' && overflow !== 'scroll') return false
  return axis === 'x' ? el.scrollWidth - el.clientWidth > 1 : el.scrollHeight - el.clientHeight > 1
}

export function installWheelAxisScroll(): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    if (event.deltaY === 0) return
    let node: Element | null = event.target instanceof Element ? event.target : null
    let horizontal: HTMLElement | null = null
    while (node && node !== document.documentElement) {
      // 垂直优先：最近的可滚动容器纵向能动就交回原生，这里只做「滚不动方向」的兜底转换
      if (scrollableOn(node, 'y')) return
      if (scrollableOn(node, 'x')) {
        horizontal = node
        break
      }
      node = node.parentElement
    }
    if (!horizontal) return
    const max = horizontal.scrollWidth - horizontal.clientWidth
    if (event.deltaY > 0 && horizontal.scrollLeft >= max - 1) return
    if (event.deltaY < 0 && horizontal.scrollLeft <= 0) return
    // React 合成的 onWheel 是 passive 监听，preventDefault 无效，所以挂的是 document 原生事件
    event.preventDefault()
    horizontal.scrollLeft += event.deltaY
  }
  document.addEventListener('wheel', onWheel, { passive: false })
  return () => document.removeEventListener('wheel', onWheel)
}
