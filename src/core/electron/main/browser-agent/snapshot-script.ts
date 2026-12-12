import type { FormFieldState, FormStatePayload, InteractionSignature, SnapshotIndexPayload, SnapshotNode } from './snapshot-types'

/**
 * 在页面里执行的快照脚本（Playwright 会序列化这个函数源码到渲染进程）。
 *
 * 采集的是「可持续引用的节点索引」：交互元素带 ref，结构节点（标题/区域/对话框/表格/列表）
 * 保留骨架，正文以 text 记录。返回 scanned/indexed/unindexedInteractive/captureTruncated
 * 让调用方能诚实报告「索引是否完整」，而不是用一个固定上限假装扫全。
 *
 * 页内函数是**逐函数源码序列化**的：函数体内不能引用模块级辅助函数，否则到页面里就是
 * `ReferenceError`。但「字段容器（fieldHolder）/ 字段 label（fieldLabelText）」这套解析要在四个
 * 页内函数里各用一份（索引、ref 身份校验、表单读模型、动作摘要），手抄多份正是 M1/M2 那次
 * 名字漂移的根因。所以约定：这类共用写法用 `// #region page-helper:<tag>` 包起来并保持**逐字相同**，
 * `test/browser/page-helper-parity.test.mjs` 逐块比对源码——只改一处不改全部会直接失败。
 * 字段容器必须从 `parentElement` 起往上找：`data-form-field-id` 同时落在控件自身和含 label 的
 * formily-item 上，`closest()` 会命中控件自己，label / 必填星号就全拿不到了。
 */
export function collectBrowserSnapshotIndex(maxNodes = 4000): SnapshotIndexPayload {
  const doc = (globalThis as unknown as { document: any }).document
  const loc = (globalThis as unknown as { location: any }).location
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const all = doc.getElementsByTagName('*') as HTMLCollection
  const nodes: SnapshotNode[] = []
  let visited = 0
  let truncated = false
  const MAX_VISITED = 15_000
  // option/menuitem/treeitem 也要能拿 ref：自定义下拉的选项就是裸 div + role，拿不到 ref 就点不了。
  const INTERACTIVE_ROLES = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'switch', 'slider', 'tab', 'menuitem', 'option', 'treeitem'])
  const TEXT_TAGS = new Set(['p', 'li', 'td', 'th', 'pre', 'blockquote', 'dt', 'dd', 'figcaption', 'caption'])
  const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea'])
  // 交互容器里嵌套的交互元素：`span[role="button"]` 里包着「选择文件」、可点卡片里包着链接。
  const NESTED_INTERACTIVE_PROBE = 'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="option"], [role="menuitem"], [role="treeitem"], [role="tab"], [role="checkbox"], [role="radio"], [role="combobox"], [role="searchbox"], [role="textbox"], [role="switch"]'
  const STRUCTURAL_TAGS = new Set(['nav', 'main', 'header', 'footer', 'dialog', 'table', 'ul', 'ol', 'form', 'article'])
  // 弹层特征：这些容器下的叶子文本要当选项索引，否则「屏幕上看得见的选项」永远搜不到。
  const POPUP_HINT = /(option|menuitem|dropdown|popper|listbox|select__list|select__dropdown|menu-item|menu__list)/i
  const usedRefs = new Set<string>()
  const emittedElements = new Set<Element>()
  const previouslyRefed = Array.from(doc.querySelectorAll('[data-agent-ref]')) as Element[]
  let refSeq = 0
  for (const el of previouslyRefed) {
    const value = el.getAttribute('data-agent-ref') || ''
    if (/^e\d+$/.test(value)) {
      const num = Number(value.slice(1))
      if (Number.isFinite(num) && num > refSeq) refSeq = num
    } else {
      el.removeAttribute('data-agent-ref')
    }
  }

  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const clip = (value: string, max: number): { text: string; truncated: boolean } => (value.length > max ? { text: `${value.slice(0, max)}…`, truncated: true } : { text: value, truncated: false })

  const isVisibleByStyle = (el: Element): boolean => {
    const style = styleOf(el)
    if (!style) return true
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
  }

  /**
   * 是否有真实盒子。零尺寸**只影响该节点自身要不要索引**，不再阻断下钻：
   * `overflow:hidden` + fixed 容器的应用常把 `body` / 根容器撑成 0 高（如 chat.deepseek.com：body 386×0），
   * 但这层包裹下的子树是可见的；早期版本在根节点就 return，导致快照返回 0 个 ref。
   */
  const hasBox = (el: Element): boolean => {
    const rect = (el as HTMLElement).getBoundingClientRect?.()
    if (!rect) return true
    return rect.width > 1 && rect.height > 1
  }

  const textOf = (el: Element): string => collapse(((el as HTMLElement).innerText || el.textContent || '') as string)

  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return el.getAttribute('href') ? 'link' : null
    if (tag === 'button') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button'
      if (type === 'search') return 'searchbox'
      if (type === 'hidden') return null
      return 'textbox'
    }
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'img') return 'img'
    if (tag === 'iframe') return 'iframe'
    if (STRUCTURAL_TAGS.has(tag)) return tag === 'ul' || tag === 'ol' ? 'list' : tag
    return null
  }

  // 字段容器 / 字段 label 的解析：四个页内函数共用一套写法（region 段必须逐字相同，见文件头）。
  // #region page-helper:fieldHolder
  const fieldHolder = (el: Element): Element | null => {
    let node: Element | null = el.parentElement
    for (let depth = 0; depth < 12 && node; depth += 1) {
      if (node.hasAttribute?.('data-form-field-id')) {
        const id = node.getAttribute('data-form-field-id')
        let outer = node
        let up = node.parentElement
        for (let hop = 0; hop < 4 && up; hop += 1) {
          if (id && up.getAttribute('data-form-field-id') === id) outer = up
          up = up.parentElement
        }
        return outer
      }
      node = node.parentElement
    }
    return ((el as Element).closest?.('[class*="formily-item"], [class*="form-item"], .field, [class*="field-"]') as Element | null) ?? null
  }
  // #endregion page-helper:fieldHolder
  // #region page-helper:fieldLabelText
  const fieldLabelText = (el: Element, holder: Element | null): string => {
    const labels = (el as HTMLInputElement).labels
    if (labels && labels.length > 0) {
      const text = collapse(labels[0].innerText || labels[0].textContent || '')
      if (text) return text
    }
    if (!holder) return ''
    const label = holder.querySelector('label, [class*="label"], legend') as HTMLElement | null
    return label ? collapse(label.innerText || label.textContent || '') : ''
  }
  // #endregion page-helper:fieldLabelText

  /**
   * 表单控件的可读名字：`<label>` / 字段容器里的 label / 字段名属性。
   * 表单输入框通常既没有 aria-label 也没有 placeholder，光靠 innerText 拿不到名字，
   * 于是 `search "项目角色"` 会 0 命中——这是最坑的一类假阴性。
   * label 放在字段容器里（而不是控件的 5 层祖先内）时，只能靠 fieldHolder 才找得到。
   */
  const controlLabel = (el: Element): string => {
    const tag = el.tagName.toLowerCase()
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return ''
    const text = fieldLabelText(el, fieldHolder(el))
    if (text && text.length <= 60) return text
    return el.getAttribute('data-form-field-name') || el.getAttribute('name') || ''
  }

  const fieldIdOf = (el: Element): string => {
    const holder = (el as Element).closest?.('[data-form-field-id]') as Element | null
    return holder?.getAttribute('data-form-field-id') || el.getAttribute('data-form-field-id') || ''
  }

  const nameOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label')
    if (aria) return collapse(aria)
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const label = doc.getElementById(labelledBy.split(/\s+/)[0]) as HTMLElement | null
      if (label) return collapse(label.innerText || label.textContent || '')
    }
    const tag = el.tagName.toLowerCase()
    if (tag === 'img') return collapse(el.getAttribute('alt') || '')
    if (tag === 'iframe') return collapse(el.getAttribute('title') || el.getAttribute('src') || '')
    // label 优先于 placeholder：表单控件的 placeholder 常是「请输入」这种通用文案，按它搜不到字段。
    const control = controlLabel(el)
    if (control) return control
    const placeholder = el.getAttribute('placeholder')
    if (placeholder) return collapse(placeholder)
    const value = (el as HTMLInputElement).value
    if ((tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'submit') || tag === 'button') {
      const label = textOf(el) || collapse(value || '')
      if (label) return label
    }
    return textOf(el)
  }

  const pushNode = (el: Element, role: string, depth: number, parentRef: string | undefined, refable: boolean): string | undefined => {
    if (nodes.length >= maxNodes) {
      truncated = true
      return undefined
    }
    const node: SnapshotNode = { role, depth, visible: true, enabled: true }
    if (parentRef) node.parentRef = parentRef
    const tag = el.tagName.toLowerCase()
    node.tag = tag
    const nameRaw = collapse(nameOf(el))
    if (nameRaw) {
      const clipped = clip(nameRaw, 160)
      node.name = clipped.text
      if (clipped.truncated) node.fieldTruncated = true
    }
    if (refable) {
      const previous = el.getAttribute('data-agent-ref') || ''
      let ref = ''
      if (/^e\d+$/.test(previous) && !usedRefs.has(previous)) ref = previous
      else {
        refSeq += 1
        ref = `e${refSeq}`
        while (usedRefs.has(ref)) {
          refSeq += 1
          ref = `e${refSeq}`
        }
        el.setAttribute('data-agent-ref', ref)
      }
      usedRefs.add(ref)
      emittedElements.add(el)
      node.ref = ref
      // 名字同时记到属性上：动作摘要不用再猜「这个 ref 是什么」，也不会因两次解析差异误报 REF_STALE。
      if (node.name) el.setAttribute('data-agent-name', node.name)
      else el.removeAttribute('data-agent-name')
    }
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const type = (el.getAttribute('type') || '').toLowerCase()
      node.type = type
      const value = (el as HTMLInputElement).value
      if (typeof value === 'string' && value) {
        if (type === 'password') node.value = '••••••'
        else {
          const clipped = clip(value, 120)
          node.value = clipped.text
          if (clipped.truncated) node.fieldTruncated = true
        }
      }
      if (type === 'checkbox' || type === 'radio') node.checked = Boolean((el as HTMLInputElement).checked)
      if (el.getAttribute('aria-checked') === 'true') node.checked = true
      const placeholder = el.getAttribute('placeholder')
      if (placeholder) node.placeholder = collapse(placeholder)
      node.enabled = !(el as HTMLInputElement).disabled && el.getAttribute('aria-disabled') !== 'true'
      const fieldId = fieldIdOf(el)
      if (fieldId) node.fieldId = fieldId
    } else if (el.getAttribute('aria-disabled') === 'true') {
      node.enabled = false
    }
    if (tag === 'a') {
      const href = (el as HTMLAnchorElement).href
      if (href) {
        const clipped = clip(href, 200)
        node.href = clipped.text
        if (clipped.truncated) node.fieldTruncated = true
      }
    }
    nodes.push(node)
    return node.ref
  }

  /**
   * 原生 `<select>` 的选项不进索引的话，模型不知道该 select 什么值，只能盲试。
   * 选项本身不可点（走 select 动作），所以不给 ref，只给名字与值。
   */
  const pushNativeOptions = (el: Element, selectRef: string | undefined, depth: number): void => {
    const options = (el as HTMLSelectElement).options
    if (!options) return
    for (let index = 0; index < options.length && index < 50; index += 1) {
      const option = options[index]
      if (!option) continue
      if (nodes.length >= maxNodes) {
        truncated = true
        return
      }
      const text = collapse(option.text || option.value || '')
      if (!text) continue
      const node: SnapshotNode = { role: 'option', depth: depth + 1, visible: true, enabled: !option.disabled, tag: 'option', name: text.slice(0, 120) }
      if (selectRef) node.parentRef = selectRef
      const value = clip(option.value || '', 120)
      if (value.text) node.value = value.text
      if (option.selected) node.checked = true
      nodes.push(node)
    }
  }

  /**
   * 子树里是否有交互元素：`<li><a href>` / `<p><button>` 这类容器不能只用 text 结束子树，
   * 否则列表/段落里的链接、按钮永远拿不到 ref（fixture 首页曾有 12 条链接全部不可 ref）。
   */
  const hasInteractiveDescendant = (el: Element, depth = 0): boolean => {
    if (depth > 8) return false
    for (const child of Array.from(el.children ?? []) as Element[]) {
      if (child.nodeType !== 1) continue
      const childTag = child.tagName.toLowerCase()
      if (INTERACTIVE_TAGS.has(childTag)) {
        if (childTag !== 'a' || child.getAttribute('href')) return true
      }
      if (INTERACTIVE_ROLES.has((child.getAttribute('role') || '').toLowerCase())) return true
      if (hasInteractiveDescendant(child, depth + 1)) return true
    }
    return false
  }

  /** 叶子文本是否落在弹层容器里（自定义下拉/右键菜单/popper）。 */
  const isPopupItem = (el: Element): boolean => {
    let scope: Element | null = el
    for (let depth = 0; depth < 5 && scope; depth += 1) {
      const role = (scope.getAttribute('role') || '').toLowerCase()
      if (role === 'option' || role === 'menuitem' || role === 'treeitem' || role === 'listbox' || role === 'menu') return true
      const cls = scope.getAttribute('class') || ''
      if (cls && POPUP_HINT.test(cls)) return true
      scope = scope.parentElement
    }
    return false
  }

  const walk = (el: Element, depth: number, parentRef: string | undefined, restricted = false): void => {
    if (nodes.length >= maxNodes) {
      truncated = true
      return
    }
    visited += 1
    if (visited > MAX_VISITED) {
      truncated = true
      return
    }
    if (el.nodeType !== 1) return
    if (!isVisibleByStyle(el)) return
    const boxed = hasBox(el)
    const tag = el.tagName.toLowerCase()
    const role = roleOf(el)
    let childParentRef = parentRef
    if (role) {
      if (role === 'iframe') {
        if (boxed) pushNode(el, role, depth, parentRef, false)
        return
      }
      const refable = INTERACTIVE_ROLES.has(role)
      // 零尺寸的交互容器不索引，但不代表子节点不可见：非 refable 继续下钻。
      if (boxed) childParentRef = pushNode(el, role, depth, parentRef, refable) ?? parentRef
      if (refable) {
        if (tag === 'select') pushNativeOptions(el, childParentRef, depth)
        // 交互容器里还可能套着交互元素（`span[role="button"]` 里包着「选择文件」按钮、
        // 可点卡片里包着链接）：只下钻索引其中的交互节点，否则内层控件永远拿不到 ref，
        // 而且会被算进「漏索引」却连累搜索看起来正常。
        if (el.querySelector?.(NESTED_INTERACTIVE_PROBE)) {
          for (const child of Array.from(el.children ?? []) as Element[]) {
            walk(child, Math.min(depth + 1, 30), childParentRef, true)
            if (nodes.length >= maxNodes) {
              truncated = true
              return
            }
          }
        }
        return
      }
    } else if (!restricted && TEXT_TAGS.has(tag) && !hasInteractiveDescendant(el)) {
      const text = textOf(el)
      if (boxed && text.length > 1) {
        if (nodes.length < maxNodes) {
          const clipped = clip(text, 240)
          const node: SnapshotNode = { role: 'text', depth, visible: true, enabled: true, tag }
          if (parentRef) node.parentRef = parentRef
          node.text = clipped.text
          if (clipped.truncated) node.fieldTruncated = true
          nodes.push(node)
        }
        return
      }
    } else if (!restricted && el.children.length === 0 && isPopupItem(el)) {
      // 弹层选项：裸 div + 文本，没有 role 也没有 a/button，只能按容器特征认。
      const text = textOf(el)
      if (boxed && text.length > 1) {
        pushNode(el, 'option', depth, parentRef, true)
        return
      }
    }
    for (const child of Array.from(el.children) as Element[]) {
      walk(child, Math.min(depth + 1, 30), childParentRef, restricted)
      if (nodes.length >= maxNodes) {
        truncated = true
        return
      }
    }
  }

  if (doc.body) walk(doc.body, 0, undefined)
  if (!truncated) {
    for (const el of previouslyRefed) {
      if (!emittedElements.has(el) && el.getAttribute('data-agent-ref')) {
        el.removeAttribute('data-agent-ref')
        el.removeAttribute('data-agent-name')
      }
    }
  }

  // 「可见但没索引到」的交互元素数：搜索 0 命中时它是判断假阴性的唯一依据。
  // 只有计数不够用（模型无法判断漏的是不是自己要找的），所以带上前几个的具体描述。
  let unindexedInteractive = 0
  const unindexedInteractiveSamples: string[] = []
  const describeUnindexed = (el: Element): string => {
    const tag = el.tagName.toLowerCase()
    const role = el.getAttribute('role') || roleOf(el) || tag
    const text = collapse(el.getAttribute('aria-label') || (el as HTMLInputElement).value || textOf(el)).slice(0, 30)
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean)[0] || ''
    return `${role}${text ? ` "${text}"` : ''}${cls ? ` .${cls}` : ''}`
  }
  if (!truncated) {
    const probe = doc.querySelectorAll('input, textarea, select, button, a[href], [role="option"], [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="menuitem"], [role="tab"]')
    let checked = 0
    for (const el of probe as unknown as Element[]) {
      if (checked >= 800) break
      checked += 1
      if (el.getAttribute('data-agent-ref')) continue
      if ((el.getAttribute('type') || '').toLowerCase() === 'hidden') continue
      if (!isVisibleByStyle(el) || !hasBox(el)) continue
      unindexedInteractive += 1
      if (unindexedInteractiveSamples.length < 3) unindexedInteractiveSamples.push(describeUnindexed(el))
    }
  }

  return {
    url: String(loc?.href ?? ''),
    title: String(doc.title ?? ''),
    totalNodes: all.length,
    scannedNodes: visited,
    indexedNodes: nodes.length,
    captureTruncated: truncated,
    unindexedInteractive,
    unindexedInteractiveSamples,
    nodes,
  }
}

/** 操作前校验：ref 是否仍指向同一身份（role/名称/可见性）。 */
export function describeBrowserRef(ref: string): { exists: boolean; role: string; name: string; visible: boolean; enabled: boolean } {
  const doc = (globalThis as unknown as { document: any }).document
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const el = doc.querySelector(`[data-agent-ref="${String(ref).replace(/"/g, '')}"]`) as Element | null
  if (!el) return { exists: false, role: '', name: '', visible: false, enabled: false }
  const tag = el.tagName.toLowerCase()
  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()
  // 字段容器 / 字段 label 的解析：四个页内函数共用一套写法（region 段必须逐字相同，见文件头）。
  // #region page-helper:fieldHolder
  const fieldHolder = (el: Element): Element | null => {
    let node: Element | null = el.parentElement
    for (let depth = 0; depth < 12 && node; depth += 1) {
      if (node.hasAttribute?.('data-form-field-id')) {
        const id = node.getAttribute('data-form-field-id')
        let outer = node
        let up = node.parentElement
        for (let hop = 0; hop < 4 && up; hop += 1) {
          if (id && up.getAttribute('data-form-field-id') === id) outer = up
          up = up.parentElement
        }
        return outer
      }
      node = node.parentElement
    }
    return ((el as Element).closest?.('[class*="formily-item"], [class*="form-item"], .field, [class*="field-"]') as Element | null) ?? null
  }
  // #endregion page-helper:fieldHolder
  // #region page-helper:fieldLabelText
  const fieldLabelText = (el: Element, holder: Element | null): string => {
    const labels = (el as HTMLInputElement).labels
    if (labels && labels.length > 0) {
      const text = collapse(labels[0].innerText || labels[0].textContent || '')
      if (text) return text
    }
    if (!holder) return ''
    const label = holder.querySelector('label, [class*="label"], legend') as HTMLElement | null
    return label ? collapse(label.innerText || label.textContent || '') : ''
  }
  // #endregion page-helper:fieldLabelText
  /**
   * 名字链必须与 collectBrowserSnapshotIndex 的 nameOf 对齐：label → placeholder → 整段文本，
   * 并按 160 字裁剪。两边不一致的话，ref 身份校验会把「索引里是 label、现场读到别的」误报成 REF_STALE。
   * label 本身也走同一段 fieldLabelText（region），连 60 字上限都与索引一致。
   */
  const describeControlName = (target: Element, targetTag: string): string => {
    const controlLabel = (): string => {
      if (targetTag !== 'input' && targetTag !== 'textarea' && targetTag !== 'select') return ''
      const text = fieldLabelText(target, fieldHolder(target))
      if (text && text.length <= 60) return text
      return target.getAttribute('data-form-field-name') || target.getAttribute('name') || ''
    }
    const ariaLabelledBy = target.getAttribute('aria-labelledby')
    const labelled = ariaLabelledBy ? (doc.getElementById(ariaLabelledBy.split(/\s+/)[0]) as HTMLElement | null) : null
    const fallbackText = collapse((target as HTMLElement).innerText || target.textContent || '')
    const value = (target as HTMLInputElement).value
    const raw = collapse(target.getAttribute('aria-label') || (labelled ? labelled.innerText || labelled.textContent || '' : '') || controlLabel() || target.getAttribute('placeholder') || fallbackText || (typeof value === 'string' ? value : ''))
    return raw.length > 160 ? `${raw.slice(0, 160)}…` : raw
  }
  const explicit = el.getAttribute('role')
  let role = explicit || ''
  if (!role) {
    if (tag === 'a') role = el.getAttribute('href') ? 'link' : ''
    else if (tag === 'button') role = 'button'
    else if (tag === 'select') role = 'combobox'
    else if (tag === 'textarea') role = 'textbox'
    else if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      role = type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : type === 'submit' || type === 'button' || type === 'reset' ? 'button' : type === 'search' ? 'searchbox' : 'textbox'
    }
  }
  const name = describeControlName(el, tag)
  const style = styleOf(el)
  const rect = (el as HTMLElement).getBoundingClientRect?.()
  const visible = Boolean(style && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') && (!rect || (rect.width > 1 && rect.height > 1))
  const enabled = !(el as HTMLInputElement).disabled && el.getAttribute('aria-disabled') !== 'true'
  return { exists: true, role, name, visible, enabled }
}

/**
 * 表单读模型（browser_snapshot mode="form"）：把「label / 必填 / 当前值 / 校验错误 / 是否为空」
 * 一次读出来。以前这一步只能靠模型自己写 evaluate 扒 DOM，而每个站点的类名都不一样。
 */
export function collectFormState(maxFields = 200): FormStatePayload {
  const doc = (globalThis as unknown as { document: any }).document
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const isVisible = (el: Element): boolean => {
    const style = styleOf(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
    const rect = (el as HTMLElement).getBoundingClientRect?.()
    return rect ? rect.width > 1 && rect.height > 1 : true
  }
  // 字段容器 / 字段 label 的解析：四个页内函数共用一套写法（region 段必须逐字相同，见文件头）。
  // #region page-helper:fieldHolder
  const fieldHolder = (el: Element): Element | null => {
    let node: Element | null = el.parentElement
    for (let depth = 0; depth < 12 && node; depth += 1) {
      if (node.hasAttribute?.('data-form-field-id')) {
        const id = node.getAttribute('data-form-field-id')
        let outer = node
        let up = node.parentElement
        for (let hop = 0; hop < 4 && up; hop += 1) {
          if (id && up.getAttribute('data-form-field-id') === id) outer = up
          up = up.parentElement
        }
        return outer
      }
      node = node.parentElement
    }
    return ((el as Element).closest?.('[class*="formily-item"], [class*="form-item"], .field, [class*="field-"]') as Element | null) ?? null
  }
  // #endregion page-helper:fieldHolder
  // #region page-helper:fieldLabelText
  const fieldLabelText = (el: Element, holder: Element | null): string => {
    const labels = (el as HTMLInputElement).labels
    if (labels && labels.length > 0) {
      const text = collapse(labels[0].innerText || labels[0].textContent || '')
      if (text) return text
    }
    if (!holder) return ''
    const label = holder.querySelector('label, [class*="label"], legend') as HTMLElement | null
    return label ? collapse(label.innerText || label.textContent || '') : ''
  }
  // #endregion page-helper:fieldLabelText
  const labelOf = (el: Element, holder: Element | null): string => {
    // 控件自带的 label 优先（`for=` 关联到容器外的那种），其次 aria-label，最后才是字段容器里的 label。
    const own = fieldLabelText(el, null)
    if (own) return own
    const aria = el.getAttribute('aria-label')
    if (aria) return collapse(aria)
    const fromHolder = fieldLabelText(el, holder)
    if (fromHolder) return fromHolder.slice(0, 60)
    return collapse(el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('data-form-field-name') || '')
  }
  const requiredOf = (el: Element, holder: Element | null): boolean => {
    if ((el as HTMLInputElement).required === true) return true
    if (el.getAttribute('aria-required') === 'true') return true
    if (!holder) return false
    if (holder.querySelector('[class*="asterisk"], [class*="required"]')) return true
    // 星号写死在 label 文本里（`学校名称*`）是最常见的一种必填标记，既没有 required 属性、
    // 也没有 asterisk 类名。不补这条，`required:false` 会和它自己带的星号自相矛盾。
    // fieldLabelText 两条来源都看（labels[0] 优先，其次字段容器里的 label）。
    return /[*＊]/.test(fieldLabelText(el, holder))
  }
  const errorOf = (holder: Element | null): string => {
    if (!holder) return ''
    const parts: string[] = []
    for (const node of holder.querySelectorAll('[class*="explain"], [class*="error"], [role="alert"]') as unknown as Element[]) {
      const text = collapse((node as HTMLElement).innerText || (node as HTMLElement).textContent || '')
      if (text && text.length <= 120 && !parts.includes(text)) parts.push(text)
    }
    return parts.join(' / ')
  }
  /**
   * 当前值：控件自身的 value 优先；自定义下拉常把选中项只写在展示文本/属性里
   * （`input.value` 永远不回写），这类要读出来并标明来源，否则 `mode:"form"` 会把已选的下拉报成空。
   */
  const valueOf = (el: Element, holder: Element | null): { text: string; from: 'input' | 'display' | '' } => {
    const tag = el.tagName.toLowerCase()
    if (tag === 'select') {
      const select = el as HTMLSelectElement
      const picked = Array.from(select.selectedOptions ?? []).map((option) => collapse(option.text || option.value || ''))
      const text = picked.filter(Boolean).join(' / ')
      return { text, from: text ? 'input' : '' }
    }
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (type === 'checkbox' || type === 'radio') return { text: '', from: '' }
    const raw = (el as HTMLInputElement).value || ''
    if (type === 'password') return { text: raw ? '••••••' : '', from: raw ? 'input' : '' }
    if (raw) return { text: raw, from: 'input' }
    // 只有「像下拉的控件」才做展示文本回退：普通输入框的祖先容器里可能漂着占位文案/帮助文字，
    // 读它会把空字段说成已填。
    const comboish = (el.getAttribute('role') || '').toLowerCase() === 'combobox' || el.getAttribute('aria-haspopup') !== null || el.getAttribute('aria-expanded') !== null || (el as HTMLInputElement).readOnly === true
    if (!comboish) return { text: '', from: '' }
    // 「请选择」这类占位文案不是选中值；漏了这条，必填但是空的字段会被报成已填。
    const usable = (value: string): string => (value && !/^(请选择|请输入|select|choose|search|搜索|暂无)/i.test(value) ? value : '')
    const own = usable(collapse(el.getAttribute('aria-valuetext') || el.getAttribute('data-value') || ''))
    if (own) return { text: own, from: 'display' }
    // 选中值常挂在 selector 容器上（`data-value` / `data-selected-value`），或直接是它的展示文本。
    // 同一字段里可能还有区号/证件类型这类兄弟控件：含第二个控件的容器不能代表本控件的值，
    // 否则空手机号会被误读成 “+86”。
    let node = el.parentElement
    for (let hop = 0; hop < 4 && node && node !== holder; hop += 1) {
      const attr = usable(collapse(node.getAttribute('data-value') || node.getAttribute('data-value-text') || node.getAttribute('data-selected-value') || ''))
      if (attr) return { text: attr, from: 'display' }
      if (node.querySelectorAll('input, textarea, select').length <= 1) {
        const shown = usable(collapse((node as HTMLElement).innerText || node.textContent || ''))
        if (shown) return { text: shown, from: 'display' }
      }
      node = node.parentElement
    }
    return { text: '', from: '' }
  }

  const candidates = Array.from(doc.querySelectorAll('input, textarea, select') as unknown as Element[])
  const fields: FormFieldState[] = []
  let emptyRequired = 0
  let errorCount = 0
  let truncated = false
  for (const el of candidates) {
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (type === 'hidden') continue
    const visible = isVisible(el)
    // 美化过的上传框把 input[type=file] 藏成零尺寸：按可见性过滤的话，
    // 表单读模型里「附件/简历」这类字段会直接消失（用户明明看得见上传按钮）。
    if (!visible && type !== 'file') continue
    if (fields.length >= maxFields) {
      truncated = true
      break
    }
    const holder = fieldHolder(el)
    const kind = el.tagName.toLowerCase() === 'select' ? 'select' : el.tagName.toLowerCase() === 'textarea' ? 'textarea' : (el as HTMLInputElement).readOnly === true ? 'select' : type || 'text'
    const read = valueOf(el, holder)
    const value = read.text
    const checked = type === 'checkbox' || type === 'radio' ? Boolean((el as HTMLInputElement).checked) : undefined
    let empty = !value
    if (checked !== undefined) empty = !checked
    if (type === 'file') empty = !((el as HTMLInputElement).files?.length ?? 0)
    const required = requiredOf(el, holder)
    const error = errorOf(holder)
    if (required && empty) emptyRequired += 1
    if (error) errorCount += 1
    const field: FormFieldState = { label: labelOf(el, holder), kind, required, visible, empty }
    const fieldId = holder?.getAttribute('data-form-field-id')
    if (fieldId) field.fieldId = fieldId
    if (value) field.value = value.length > 160 ? `${value.slice(0, 160)}…` : value
    if (value && read.from === 'display') field.valueFrom = 'display'
    if (checked !== undefined) field.checked = checked
    const placeholder = el.getAttribute('placeholder')
    if (placeholder) field.placeholder = collapse(placeholder)
    if (error) field.error = error
    fields.push(field)
  }
  return { fields, emptyRequired, errorCount, truncated }
}

/**
 * 交互签名：点击前后各采一次。差值能回答「这次点击到底把页面变成了什么」——
 * 展开/收起、多出几个选项、弹出对话框，模型不用再自己截图或写脚本确认。
 */
export function captureInteractionSignature(): InteractionSignature {
  const doc = (globalThis as unknown as { document: any }).document
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const isVisible = (el: Element): boolean => {
    const style = styleOf(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false
    const rect = (el as HTMLElement).getBoundingClientRect?.()
    return rect ? rect.width > 1 && rect.height > 1 : true
  }
  // 弹层特征与快照索引里的 POPUP_HINT 保持一致：自定义下拉的选项类名千奇百怪，
  // 但只要容器像弹层、元素像条目，就该算进去（计数会做嵌套去重）。
  const probe = ['[role="option"]', '[role="menuitem"]', '[role="treeitem"]', '[class*="dropdown"] [class*="item"]', '[class*="popper"] [class*="item"]', '[class*="listbox"] [class*="item"]', '[class*="select__list"] [class*="item"]', '[class*="menu__list"] [class*="item"]', '[class*="option"]'].join(', ')
  const candidates: Element[] = []
  for (const el of Array.from(doc.querySelectorAll(probe) as unknown as Element[])) {
    if (candidates.length >= 400) break
    if (isVisible(el)) candidates.push(el)
  }
  // 同一个选项常是三层嵌套（item / item__content / item__check），只保留最外层：
  // 否则“打开了 5 个选项”会报成 10–15，差值也就失去意义。
  const options = candidates.filter((el) => !candidates.some((other) => other !== el && other.contains(el)))
  const optionSample = options
    .slice(0, 5)
    .map((el) => collapse((el as HTMLElement).innerText || el.textContent || '').slice(0, 24))
    .filter(Boolean)
  const expanded: string[] = []
  for (const el of Array.from(doc.querySelectorAll('[aria-expanded]') as unknown as Element[])) {
    if (expanded.length >= 5 || !isVisible(el)) continue
    const name = collapse(el.getAttribute('aria-label') || (el as HTMLElement).innerText || '').slice(0, 24)
    expanded.push(`${name || el.tagName.toLowerCase()}:${el.getAttribute('aria-expanded')}`)
  }
  let dialogCount = 0
  for (const el of Array.from(doc.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]') as unknown as Element[])) {
    if (isVisible(el)) dialogCount += 1
  }
  const active = doc.activeElement as HTMLElement | null
  // 焦点在 body 上时 innerText 是整页正文，等于没信息；只报具体控件。
  let focus = ''
  if (active && active !== (doc.body as HTMLElement) && active !== (doc.documentElement as HTMLElement)) {
    const label = active.getAttribute('aria-label') || active.getAttribute('placeholder') || active.getAttribute('name') || ''
    focus = collapse(label || active.innerText || '').slice(0, 24)
  }
  return {
    optionCount: options.length,
    optionSample,
    expanded,
    dialogCount,
    focus,
    domNodes: doc.getElementsByTagName('*').length,
  }
}

/**
 * 滚动：先找真正的滚动容器，再按模式滚。
 * 很多应用把页面滚在 `div` 里（`window.scrollTo` 无效），模型不该为此再写 evaluate。
 */
export function scrollDocumentInPage(options: { mode: 'up' | 'down' | 'top' | 'bottom'; amount: number }): { container: string; scrollTop: number; scrollHeight: number; clientHeight: number } {
  const doc = (globalThis as unknown as { document: any }).document
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const describe = (el: Element): string => {
    const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 2).join('.')
    return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`
  }
  const candidates: Element[] = []
  const root = doc.scrollingElement as Element | null
  if (root) candidates.push(root)
  const probe = doc.getElementsByTagName('*') as HTMLCollection
  const limit = Math.min(probe.length, 8_000)
  for (let index = 0; index < limit; index += 1) {
    const el = probe[index] as Element
    if (el.scrollHeight <= el.clientHeight + 100) continue
    const style = styleOf(el)
    const overflow = style ? `${style.overflowY}` : ''
    if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue
    candidates.push(el)
  }
  let target: Element | null = candidates[0] ?? null
  for (const el of candidates) {
    if (!target || el.scrollHeight > target.scrollHeight) target = el
  }
  if (!target) return { container: 'none', scrollTop: 0, scrollHeight: 0, clientHeight: 0 }
  const max = Math.max(0, target.scrollHeight - target.clientHeight)
  const current = target.scrollTop
  const next = options.mode === 'top' ? 0 : options.mode === 'bottom' ? max : Math.min(max, Math.max(0, current + (options.mode === 'up' ? -options.amount : options.amount)))
  target.scrollTop = next
  return { container: describe(target), scrollTop: target.scrollTop, scrollHeight: target.scrollHeight, clientHeight: target.clientHeight }
}

/**
 * 动作摘要用的目标短名（页内函数，`locator.evaluate(describeActionTarget)`）：
 * 一次 click/fill 只回 `clicked` / `filled 5 chars` 时，多字段表单里无法核对改的是哪一个。
 * 拿不到名字就返回空串（摘要里不会出现空引号）。
 */
export function describeActionTarget(node: Element): string {
  const el = node as Element
  if (!el || typeof el.getAttribute !== 'function') return ''
  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()
  // 字段容器 / 字段 label 的解析：四个页内函数共用一套写法（region 段必须逐字相同，见文件头）。
  // #region page-helper:fieldHolder
  const fieldHolder = (el: Element): Element | null => {
    let node: Element | null = el.parentElement
    for (let depth = 0; depth < 12 && node; depth += 1) {
      if (node.hasAttribute?.('data-form-field-id')) {
        const id = node.getAttribute('data-form-field-id')
        let outer = node
        let up = node.parentElement
        for (let hop = 0; hop < 4 && up; hop += 1) {
          if (id && up.getAttribute('data-form-field-id') === id) outer = up
          up = up.parentElement
        }
        return outer
      }
      node = node.parentElement
    }
    return ((el as Element).closest?.('[class*="formily-item"], [class*="form-item"], .field, [class*="field-"]') as Element | null) ?? null
  }
  // #endregion page-helper:fieldHolder
  // #region page-helper:fieldLabelText
  const fieldLabelText = (el: Element, holder: Element | null): string => {
    const labels = (el as HTMLInputElement).labels
    if (labels && labels.length > 0) {
      const text = collapse(labels[0].innerText || labels[0].textContent || '')
      if (text) return text
    }
    if (!holder) return ''
    const label = holder.querySelector('label, [class*="label"], legend') as HTMLElement | null
    return label ? collapse(label.innerText || label.textContent || '') : ''
  }
  // #endregion page-helper:fieldLabelText
  const tag = el.tagName.toLowerCase()
  const trim = (value: string): string => (value.length > 40 ? `${value.slice(0, 40)}…` : value)
  const aria = el.getAttribute('aria-label')
  if (aria) return trim(collapse(aria))
  // 控件自带的 label（`for=` 关联到容器外的那种）：holder 传 null，只读 labels[0]。
  const ownLabel = fieldLabelText(el, null)
  if (ownLabel) return trim(ownLabel)
  // 交互元素自身有短文本时优先用它：`选择文件`、`添加`、`统招全日制` 比外层字段名更具体，
  // 也能区分同一个字段里的多个按钮 / 同一个下拉里的多个选项。
  const role = el.getAttribute('role') ?? ''
  // 自本文案的角色：按钮/链接/菜单项/选项/开关类，点它本身就是「点这个标签」。
  // `combobox` / `textbox` 故意不在里面：它们的自本文案常是空值或占位符，字段名才是有用信息。
  const selfNamedRoles = ['button', 'link', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'treeitem', 'checkbox', 'radio']
  const selfNamed = tag === 'button' || tag === 'a' || (role !== '' && selfNamedRoles.indexOf(role) >= 0)
  if (selfNamed) {
    // 容器型 `role=button` 不算自本文案：上传框是 `span[role=button]` 里再包真按钮和隐藏 file input，
    // 它自己的文案是「将你的简历拖拽至此处 选择文件」，盖过字段名 `简历附件` 反而更难核对。
    const container = el.querySelector('button, a[href], input, select, textarea, [role="button"], [role="link"], [role="option"]')
    const own = collapse((el as HTMLElement).innerText || el.textContent || '')
    // 只收短文本：上传区拼接了文件名、上传时间的那些文案，退回字段名更该用。
    if (!container && own && own.length <= 24) return trim(own)
  }
  // 字段容器口径与 snapshot 索引同一段 region：工作台类表单的 label 常在第 7–9 层祖先
  // （input → 若干 wrapper div → .formily-item），早先只往上扫 6 层，整页控件都拿不到名字。
  const holder = fieldHolder(el)
  if (holder) {
    const text = fieldLabelText(el, holder)
    if (text && text.length <= 40) return text
    const i18nName = holder.getAttribute('data-form-field-i18n-name')
    if (i18nName) return trim(collapse(i18nName))
  }
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const placeholder = el.getAttribute('placeholder')
    if (placeholder) return trim(collapse(placeholder))
    const value = (el as HTMLInputElement).value
    if (typeof value === 'string' && value) return trim(collapse(value))
    const name = el.getAttribute('name')
    return name ? trim(collapse(name)) : ''
  }
  const text = collapse((el as HTMLElement).innerText || el.textContent || '')
  return text ? trim(text) : ''
}
