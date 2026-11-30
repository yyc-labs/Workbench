/**
 * 模块 ID 命名空间化。
 *
 * 所有模块最终注入同一份 SVG 文档，`gradient1` 这类短 ID 极易撞车：同名时后加载的会
 * 覆盖前一个的渐变/滤镜/clipPath，表现为「模块串色」。这里在加载阶段给每个 ID 加上
 * `InstanceId__` 前缀，并同步改写所有对该 ID 的引用（url(#..)、#.. 形式的 href 等）。
 */

const ELEMENT_ID_ATTRIBUTE = 'data-element-id'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectIdMap(root: Element, prefix: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const element of Array.from(root.querySelectorAll('[id]'))) {
    const raw = element.getAttribute('id')
    if (!raw || raw.startsWith(`${prefix}__`)) continue
    map.set(raw, `${prefix}__${raw}`)
  }
  return map
}

/** 只改写「值里出现了已知 #id」的属性；未知引用（外部片段、CSS 选择器）保持原样。 */
function rewriteReferences(element: Element, pattern: RegExp, idMap: Map<string, string>): void {
  for (const attribute of Array.from(element.attributes)) {
    if (!attribute.value.includes('#')) continue
    const nextValue = attribute.value.replace(pattern, (_match, rawId: string) => idMap.get(rawId) ?? rawId)
    if (nextValue === attribute.value) continue
    element.setAttributeNS(attribute.namespaceURI, attribute.name, nextValue)
  }
}

export type SceneSvgNamespaceResult = {
  /** 命名空间化之后的模块内部标记（不含模块自身的 `<svg>` 外壳）。 */
  innerMarkup: string
  /** 模块声明的可交互节点标识集合，供 interaction 元素校验与事件委托。 */
  elementIds: string[]
  renamedIds: number
}

export function namespaceSvgRoot(root: Element, prefix: string): SceneSvgNamespaceResult {
  const idMap = collectIdMap(root, prefix)
  const serializer = new XMLSerializer()
  const elements = [root, ...Array.from(root.querySelectorAll('*'))]

  if (idMap.size > 0) {
    const pattern = new RegExp(`#(${Array.from(idMap.keys()).map(escapeRegExp).join('|')})(?![\\w-])`, 'g')
    for (const element of elements) {
      rewriteReferences(element, pattern, idMap)
    }
    for (const element of Array.from(root.querySelectorAll('[id]'))) {
      const raw = element.getAttribute('id')
      const mapped = raw ? idMap.get(raw) : undefined
      if (mapped) element.setAttribute('id', mapped)
    }
  }

  const elementIds: string[] = []
  for (const element of elements) {
    const elementId = element.getAttribute(ELEMENT_ID_ATTRIBUTE)
    if (elementId && !elementIds.includes(elementId)) elementIds.push(elementId)
  }

  const innerMarkup = Array.from(root.childNodes)
    .map((node) => serializer.serializeToString(node))
    .join('')

  return { innerMarkup, elementIds, renamedIds: idMap.size }
}
