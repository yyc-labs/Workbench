/**
 * 网页标注浮层（页面主世界脚本）。
 *
 * 由主进程通过 `executeJavaScript` 注入：这里导出的函数会被序列化成源码下发，
 * 所以函数体内不得引用模块作用域的任何东西（否则页面里会拿到 undefined）。
 *
 * 行为约定：
 * - 覆盖层只吃自己的指针事件，标注结束后整块移除，不往页面留任何节点；
 * - 页面脚本只上报结构化的「框选结果 + 备注」，不接收也不执行任何命令；
 * - 坐标按文档坐标（含滚动偏移）保存，Agent 侧更容易复现位置。
 */

export interface BrowserAnnotationScriptConfig {
  /** 顶部提示条文案。 */
  hint: string
  noteTitle: string
  notePlaceholder: string
  saveLabel: string
  cancelLabel: string
  /** 强调色（用于选框、标记与保存按钮）。 */
  accent: string
  /** 主进程已有的标注：重新进入标注模式时把它们恢复成可点击的编号标记。 */
  existing?: Array<{
    id: string
    selector: string
    tag: string
    text: string
    note: string
    rect: { x: number; y: number; width: number; height: number }
  }>
}

export interface BrowserAnnotationSubmitPayload {
  id: string
  selector: string
  tag: string
  text: string
  /** 文档坐标（已加滚动偏移）。 */
  rect: { x: number; y: number; width: number; height: number }
  note: string
}

interface AnnotationBridge {
  submit?: (payload: BrowserAnnotationSubmitPayload) => void
  /** 改已有标注的备注（编号气泡里的保存）。 */
  update?: (payload: { id: string; note: string }) => void
  cancel?: () => void
}

interface OverlayHandle {
  focus: (id: string) => void
  remove: (id: string) => void
  destroy: () => void
}

/**
 * 在页面里安装标注浮层；返回 'ready' / 'destroyed' 供主进程确认注入结果。
 * 函数内部只用页面自带的全局对象，所有类型标注在打包后都会被擦除。
 */
export function installBrowserAnnotationOverlay(config: BrowserAnnotationScriptConfig): string {
  const global = globalThis as unknown as {
    document: any
    window: any
    requestAnimationFrame: (callback: () => void) => number
    __wbBrowserAnnotation?: AnnotationBridge
    __wbBrowserAnnotationOverlay?: (OverlayHandle & { config: BrowserAnnotationScriptConfig }) | null
  }
  const doc = global.document
  const win = global.window
  if (!doc || !win) return 'destroyed'

  const KEY = '__wbBrowserAnnotationOverlay'
  const previous = global[KEY]
  if (previous && previous.config && previous.config.hint === config.hint && previous.config.accent === config.accent) return 'ready'
  if (previous) {
    try {
      previous.destroy()
    } catch {
      // 旧实例已经不可用：继续安装新的一份。
    }
  }

  const bridge = global.__wbBrowserAnnotation
  // 标注模式下的「记号笔」光标：页面级注入（浮层自己不吃指针事件，光标只能来自页面）。
  const markerCursor = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='30' height='30' viewBox='0 0 30 30'><path d='M6 26 L21 4 L25 7 L10 28 Z' fill='${config.accent}' fill-opacity='0.92' stroke='%23ffffff' stroke-width='1.6' stroke-linejoin='round'/><circle cx='6' cy='26' r='2.2' fill='%23ffffff'/></svg>") 4 26, crosshair`
  let sequence = 0
  let destroyed = false

  const host = doc.createElement('div')
  host.setAttribute('data-wb-annotation-host', '')
  host.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;z-index:2147483647;pointer-events:none;'
  const shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : null
  const root = shadow ?? host

  const style = doc.createElement('style')
  style.textContent = `
    :host { all: initial; }
    .layer {
      position: fixed; inset: 0; pointer-events: none;
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      color: #0f172a; -webkit-font-smoothing: antialiased;
      animation: wb-annot-fade 160ms ease-out;
    }
    .veil { position: fixed; inset: 0; pointer-events: none; background: color-mix(in srgb, ${config.accent} 4%, transparent); }
    .hint {
      position: fixed; z-index: 3; left: 50%; top: 14px; transform: translateX(-50%);
      display: flex; align-items: center; gap: 8px;
      padding: 6px 14px; border-radius: 999px;
      background: rgba(15, 23, 42, 0.86); color: #f8fafc;
      box-shadow: 0 10px 30px -14px rgba(15, 23, 42, 0.7);
      font-size: 12px; letter-spacing: 0.01em; pointer-events: none;
      animation: wb-annot-drop 220ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .hint i { width: 6px; height: 6px; border-radius: 999px; background: ${config.accent}; box-shadow: 0 0 0 3px color-mix(in srgb, ${config.accent} 30%, transparent); }
    .hover-outline {
      position: fixed; z-index: 0; border-radius: 6px; box-sizing: border-box;
      border: 2px solid ${config.accent};
      background: color-mix(in srgb, ${config.accent} 12%, transparent);
      box-shadow: 0 0 0 3px color-mix(in srgb, ${config.accent} 18%, transparent), 0 10px 30px -16px rgba(15, 23, 42, 0.6);
      pointer-events: none;
      /* 只在切换目标元素时更新位置：加上过渡就形成“吸附”跟手感。 */
      transition:
        left 130ms cubic-bezier(0.22, 1, 0.36, 1),
        top 130ms cubic-bezier(0.22, 1, 0.36, 1),
        width 130ms cubic-bezier(0.22, 1, 0.36, 1),
        height 130ms cubic-bezier(0.22, 1, 0.36, 1),
        opacity 120ms ease;
    }
    .hover-outline.is-hidden { opacity: 0; }
    .hover-label {
      position: fixed; z-index: 1; max-width: 260px;
      display: inline-flex; align-items: center; gap: 6px;
      padding: 3px 8px; border-radius: 6px 6px 6px 2px;
      background: ${config.accent}; color: #ffffff;
      font-size: 10.5px; font-weight: 500; line-height: 1.5;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      box-shadow: 0 8px 20px -12px rgba(15, 23, 42, 0.7);
      pointer-events: none;
      transform: translateY(-100%);
      transition: left 130ms cubic-bezier(0.22, 1, 0.36, 1), top 130ms cubic-bezier(0.22, 1, 0.36, 1), opacity 120ms ease;
    }
    .hover-label.is-hidden { opacity: 0; }
    .marker {
      position: fixed; z-index: 2; display: flex; align-items: center; justify-content: center;
      min-width: 20px; height: 20px; padding: 0 5px; border-radius: 999px;
      background: ${config.accent}; color: #ffffff; font-size: 11px; font-weight: 600;
      box-shadow: 0 6px 16px -8px rgba(15, 23, 42, 0.8);
      /* 标记可点：点一下回看之前写的备注（否则会误在同一个元素上再标一条）。 */
      pointer-events: auto; cursor: pointer;
      transform: translate(-50%, -50%);
      animation: wb-annot-pop 300ms cubic-bezier(0.22, 1, 0.36, 1);
      transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms ease;
    }
    .marker:hover { transform: translate(-50%, -50%) scale(1.12); box-shadow: 0 0 0 4px color-mix(in srgb, ${config.accent} 22%, transparent); }
    .marker.flash { animation: wb-annot-flash 900ms ease-out 2; }
    .popover .meta { margin-top: 6px; font-size: 10px; color: #94a3b8; }
    .popover {
      position: fixed; z-index: 4; width: 268px; padding: 12px;
      border-radius: 14px; background: rgba(255, 255, 255, 0.97);
      border: 1px solid rgba(15, 23, 42, 0.08);
      box-shadow: 0 24px 60px -24px rgba(15, 23, 42, 0.55), 0 2px 8px rgba(15, 23, 42, 0.08);
      animation: wb-annot-rise 200ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    /* 气泡里用正常光标：页面级的记号笔规则不会跨进影子树，这里显式声明。 */
    .popover, .popover * { cursor: auto; }
    .popover textarea { cursor: text; }
    .popover button { cursor: pointer; }
    .popover .title { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; color: #334155; }
    .popover .title span.dot { width: 6px; height: 6px; border-radius: 999px; background: ${config.accent}; }
    .popover .target { margin-top: 6px; font-size: 11px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .popover textarea {
      margin-top: 8px; width: 100%; box-sizing: border-box; min-height: 54px; max-height: 120px; resize: none;
      padding: 8px 10px; border-radius: 10px; border: 1px solid rgba(15, 23, 42, 0.12);
      background: #f8fafc; color: #0f172a; font: inherit; font-size: 12px; line-height: 1.6; outline: none;
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }
    .popover textarea:focus { border-color: ${config.accent}; box-shadow: 0 0 0 3px color-mix(in srgb, ${config.accent} 18%, transparent); background: #ffffff; }
    .popover .actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 10px; }
    .popover button {
      border: 0; cursor: pointer; font: inherit; font-size: 12px; font-weight: 500;
      padding: 5px 12px; border-radius: 999px; transition: transform 120ms ease, background-color 140ms ease, color 140ms ease;
    }
    .popover button:active { transform: scale(0.96); }
    .popover .ghost { background: transparent; color: #64748b; }
    .popover .ghost:hover { background: rgba(15, 23, 42, 0.06); color: #0f172a; }
    .popover .primary { background: ${config.accent}; color: #ffffff; box-shadow: 0 8px 20px -12px ${config.accent}; }
    .popover .primary:hover { filter: brightness(1.06); }
    @keyframes wb-annot-fade { from { opacity: 0 } to { opacity: 1 } }
    @keyframes wb-annot-drop { from { opacity: 0; transform: translate(-50%, -8px) } to { opacity: 1; transform: translate(-50%, 0) } }
    @keyframes wb-annot-rise { from { opacity: 0; transform: translateY(6px) scale(0.97) } to { opacity: 1; transform: translateY(0) scale(1) } }
    @keyframes wb-annot-pop { 0% { opacity: 0; transform: translate(-50%, -50%) scale(0.82) } 100% { opacity: 1; transform: translate(-50%, -50%) scale(1) } }
    @keyframes wb-annot-flash { 0%, 100% { box-shadow: 0 6px 16px -8px rgba(15, 23, 42, 0.8) } 50% { box-shadow: 0 0 0 10px color-mix(in srgb, ${config.accent} 26%, transparent) } }
  `
  root.appendChild(style)

  const layer = doc.createElement('div')
  layer.className = 'layer'
  root.appendChild(layer)

  const veil = doc.createElement('div')
  veil.className = 'veil'
  layer.appendChild(veil)

  const hint = doc.createElement('div')
  hint.className = 'hint'
  const hintDot = doc.createElement('i')
  hint.appendChild(hintDot)
  hint.appendChild(doc.createTextNode(config.hint))
  layer.appendChild(hint)

  // 悬停高亮：鼠标指向哪个元素，就给它套一层边框 + 左上角标签。
  const hoverOutline = doc.createElement('div')
  hoverOutline.className = 'hover-outline is-hidden'
  layer.appendChild(hoverOutline)

  const hoverLabel = doc.createElement('div')
  hoverLabel.className = 'hover-label is-hidden'
  layer.appendChild(hoverLabel)

  const markerLayer = doc.createElement('div')
  layer.appendChild(markerLayer)

  const items: Array<BrowserAnnotationSubmitPayload & { element: any }> = []

  let pressPoint: { x: number; y: number } | null = null
  let hoverElement: any = null
  let labelElement: any = null
  let hoverFrame = 0
  let hoverPoint: { target: any } | null = null
  let lastPointer: { x: number; y: number } | null = null
  let draft: { target: any; popover: any } | null = null
  /** 回看气泡（点已有标注时弹出，只读）。 */
  let notePopover: any = null
  let frame = 0

  const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

  const readRect = (element: any): { x: number; y: number; width: number; height: number } => {
    const box = element && element.getBoundingClientRect ? element.getBoundingClientRect() : null
    if (!box) return { x: 0, y: 0, width: 0, height: 0 }
    return {
      x: Math.round(box.left + win.scrollX),
      y: Math.round(box.top + win.scrollY),
      width: Math.round(box.width),
      height: Math.round(box.height),
    }
  }

  const elementLabel = (element: any): string => {
    if (!element) return ''
    const tag = String(element.tagName || '').toLowerCase()
    const text = String(element.innerText || element.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
    return text ? `${tag} · ${text.slice(0, 80)}` : tag
  }

  /**
   * 生成尽量唯一的 CSS 选择器：优先 #id，其次带 nth-of-type 的祖先链（最多 5 层）。
   * 只接受至少两段的候选——裸标签名（button / div）在当时唯一，但页面后来多出一个同类元素
   * 就会指错人；限制两段起步能大幅减少“定位到别的元素”。
   */
  const buildSelector = (element: any): string => {
    if (!element || !element.tagName) return ''
    const parts: string[] = []
    let answer = ''
    let current = element
    let depth = 0
    while (current && current.nodeType === 1 && depth < 5) {
      const tag = String(current.tagName).toLowerCase()
      const id = current.getAttribute ? String(current.getAttribute('id') || '').trim() : ''
      if (id && /^[A-Za-z_][\w-]*$/.test(id) && doc.querySelectorAll(`#${id}`).length === 1) {
        parts.unshift(`#${id}`)
        if (!answer) answer = parts.join(' > ')
        break
      }
      const parent = current.parentElement
      let selector = tag
      if (parent) {
        const siblings = Array.prototype.filter.call(parent.children, (child: any) => child.tagName === current.tagName)
        if (siblings.length > 1) selector += `:nth-of-type(${siblings.indexOf(current) + 1})`
      }
      parts.unshift(selector)
      const candidate = parts.join(' > ')
      if (!answer && parts.length >= 2 && doc.querySelectorAll(candidate).length === 1) answer = candidate
      current = parent
      depth += 1
    }
    return answer || parts.join(' > ')
  }

  /** 把高亮框贴到目标元素的视口矩形上；标签贴在框的左上角（空间不够时落到下方）。 */
  const placeOutline = (box: { left: number; top: number; width: number; height: number }, element: any): void => {
    hoverOutline.style.left = `${Math.max(0, box.left)}px`
    hoverOutline.style.top = `${Math.max(0, box.top)}px`
    hoverOutline.style.width = `${Math.max(1, box.width)}px`
    hoverOutline.style.height = `${Math.max(1, box.height)}px`
    hoverOutline.classList.remove('is-hidden')
    // 读 innerText 会强制重排：只在目标元素变了的时候重算标签文字。
    if (element !== labelElement) {
      labelElement = element
      hoverLabel.textContent = elementLabel(element)
    }
    const below = box.top < 24
    hoverLabel.style.left = `${Math.max(0, box.left)}px`
    hoverLabel.style.top = `${below ? box.top + box.height + 2 : box.top - 2}px`
    hoverLabel.style.transform = below ? 'translateY(0)' : 'translateY(-100%)'
    hoverLabel.classList.remove('is-hidden')
  }

  const hideOutline = (): void => {
    hoverOutline.classList.add('is-hidden')
    hoverLabel.classList.add('is-hidden')
    hoverElement = null
    labelElement = null
  }

  const positionMarkers = (): void => {
    for (const item of items) {
      const marker = markerLayer.querySelector(`[data-annotation-id="${item.id}"]`)
      if (!marker) continue
      let rect = item.rect
      if (item.element && item.element.isConnected !== false && item.element.getBoundingClientRect) {
        const live = item.element.getBoundingClientRect()
        if (live.width > 0 && live.height > 0) rect = { x: Math.round(live.left + win.scrollX), y: Math.round(live.top + win.scrollY), width: Math.round(live.width), height: Math.round(live.height) }
      }
      marker.style.left = `${rect.x - win.scrollX + rect.width}px`
      marker.style.top = `${rect.y - win.scrollY}px`
    }
  }

  const scheduleMarkers = (): void => {
    if (frame) return
    frame = global.requestAnimationFrame(() => {
      frame = 0
      if (!destroyed) positionMarkers()
    })
  }

  const addMarker = (item: { id: string }, index: number): void => {
    const marker = doc.createElement('div')
    marker.className = 'marker'
    marker.setAttribute('data-annotation-id', item.id)
    marker.setAttribute('role', 'button')
    marker.setAttribute('tabindex', '0')
    marker.textContent = String(index)
    // 编号标记的点击由标记自己处理，这里只负责把事件放过去。
    marker.addEventListener('click', (event: any) => {
      event.preventDefault()
      event.stopPropagation()
      showNote(item)
    })
    markerLayer.appendChild(marker)
    positionMarkers()
  }

  /** 关掉回看/编辑气泡（不碰新建气泡）。 */
  const closeNote = (): void => {
    if (!notePopover) return
    try {
      notePopover.remove()
    } catch {
      // 已移除。
    }
    notePopover = null
  }

  /**
   * 点已有标注：贴在编号标记旁弹一个预填的编辑气泡。
   * 保存只改备注（bridge.update），不新建标注；清空备注也允许。
   */
  const showNote = (item: { id: string; note?: string; selector?: string; text?: string; tag?: string }): void => {
    closeNote()
    clearPopover()
    const marker = markerLayer.querySelector(`[data-annotation-id="${item.id}"]`)
    const markerBox = marker ? marker.getBoundingClientRect() : null
    const popover = doc.createElement('div')
    popover.className = 'popover'
    popover.style.pointerEvents = 'auto'

    const title = doc.createElement('div')
    title.className = 'title'
    const dot = doc.createElement('span')
    dot.className = 'dot'
    title.appendChild(dot)
    title.appendChild(doc.createTextNode(config.noteTitle))
    popover.appendChild(title)

    const targetLine = doc.createElement('div')
    targetLine.className = 'target'
    const index = items.findIndex((entry) => entry.id === item.id)
    targetLine.textContent = `${index >= 0 ? `#${index + 1} · ` : ''}${item.selector || item.tag || ''}`
    popover.appendChild(targetLine)

    const textarea = doc.createElement('textarea')
    textarea.value = item.note || ''
    textarea.placeholder = config.notePlaceholder
    popover.appendChild(textarea)

    if (item.text) {
      const meta = doc.createElement('div')
      meta.className = 'meta'
      meta.textContent = `“${String(item.text).slice(0, 80)}”`
      popover.appendChild(meta)
    }

    const save = (): void => {
      const note = String(textarea.value || '')
        .trim()
        .slice(0, 400)
      item.note = note
      const entry = items.find((candidate) => candidate.id === item.id)
      if (entry) entry.note = note
      // 标记闪一下：确认改动落到这条标注上。
      const markerEl = markerLayer.querySelector(`[data-annotation-id="${item.id}"]`)
      if (markerEl) {
        markerEl.classList.remove('flash')
        void markerEl.offsetWidth
        markerEl.classList.add('flash')
      }
      closeNote()
      try {
        if (bridge && bridge.update) bridge.update({ id: item.id, note })
      } catch {
        // 通道断开：页面内已经改了，主进程会在下一次进入标注模式时重新下发旧值。
      }
    }

    textarea.addEventListener('keydown', (event: any) => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        closeNote()
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        save()
      }
    })

    const actions = doc.createElement('div')
    actions.className = 'actions'
    const cancel = doc.createElement('button')
    cancel.className = 'ghost'
    cancel.type = 'button'
    cancel.textContent = config.cancelLabel
    cancel.addEventListener('click', (event: any) => {
      event.stopPropagation()
      closeNote()
    })
    const confirm = doc.createElement('button')
    confirm.className = 'primary'
    confirm.type = 'button'
    confirm.textContent = config.saveLabel
    confirm.addEventListener('click', (event: any) => {
      event.stopPropagation()
      save()
    })
    actions.appendChild(cancel)
    actions.appendChild(confirm)
    popover.appendChild(actions)

    layer.appendChild(popover)
    const height = popover.offsetHeight || 170
    const width = popover.offsetWidth || 268
    const anchorLeft = markerBox ? markerBox.left : win.innerWidth / 2
    const anchorTop = markerBox ? markerBox.bottom : 80
    const left = clamp(anchorLeft - width / 2, 12, Math.max(12, win.innerWidth - width - 12))
    const top = anchorTop + 10 + height < win.innerHeight - 12 ? anchorTop + 10 : Math.max(12, anchorTop - height - 24)
    popover.style.left = `${left}px`
    popover.style.top = `${top}px`
    notePopover = popover
    textarea.focus()
    textarea.setSelectionRange(textarea.value.length, textarea.value.length)
  }

  const clearPopover = (): void => {
    if (!draft) return
    try {
      draft.popover.remove()
    } catch {
      // 已移除。
    }
    draft = null
  }

  const commitDraft = (): void => {
    if (!draft) return
    const current = draft
    const field = current.popover.querySelector('textarea')
    const note = String((field && field.value) || '')
      .trim()
      .slice(0, 400)
    const element = current.target
    const payload: BrowserAnnotationSubmitPayload = {
      id: `ann-${Date.now().toString(36)}-${((sequence += 1)).toString(36)}`,
      selector: buildSelector(element),
      tag: element && element.tagName ? String(element.tagName).toLowerCase() : '',
      text: String((element && (element.innerText || element.textContent)) || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240),
      rect: readRect(element),
      note,
    }
    clearPopover()
    hideOutline()
    items.push({ ...payload, element })
    addMarker(payload, items.length)
    try {
      if (bridge && bridge.submit) bridge.submit(payload)
    } catch {
      // 主进程通道断开：页面内标记仍在，用户可继续标注。
    }
  }

  const openPopover = (target: any, screenRect: { left: number; top: number; width: number; height: number }, anchor?: { x: number; y: number }): void => {
    clearPopover()
    const popover = doc.createElement('div')
    popover.className = 'popover'
    popover.style.pointerEvents = 'auto'

    const title = doc.createElement('div')
    title.className = 'title'
    const dot = doc.createElement('span')
    dot.className = 'dot'
    title.appendChild(dot)
    title.appendChild(doc.createTextNode(config.noteTitle))
    popover.appendChild(title)

    const targetLine = doc.createElement('div')
    targetLine.className = 'target'
    targetLine.textContent = elementLabel(target)
    popover.appendChild(targetLine)

    const textarea = doc.createElement('textarea')
    textarea.placeholder = config.notePlaceholder
    textarea.addEventListener('keydown', (event: any) => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        event.preventDefault()
        clearPopover()
        hideOutline()
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        commitDraft()
      }
    })
    popover.appendChild(textarea)

    const actions = doc.createElement('div')
    actions.className = 'actions'
    const cancel = doc.createElement('button')
    cancel.className = 'ghost'
    cancel.type = 'button'
    cancel.textContent = config.cancelLabel
    cancel.addEventListener('click', (event: any) => {
      event.stopPropagation()
      clearPopover()
      hideOutline()
    })
    const save = doc.createElement('button')
    save.className = 'primary'
    save.type = 'button'
    save.textContent = config.saveLabel
    save.addEventListener('click', (event: any) => {
      event.stopPropagation()
      commitDraft()
    })
    actions.appendChild(cancel)
    actions.appendChild(save)
    popover.appendChild(actions)

    layer.appendChild(popover)
    // 先挂到 DOM 上再量尺寸：popover 高度会随内容变化。
    const height = popover.offsetHeight || 170
    const width = popover.offsetWidth || 268
    // 锚点优先用鼠标点击处：大容器元素（整块区域/整页）用元素中心会把气泡甩到远处。
    const anchorX = anchor ? anchor.x : screenRect.left + screenRect.width / 2
    const anchorY = anchor ? anchor.y : screenRect.top + screenRect.height
    const left = clamp(anchorX - width / 2, 12, Math.max(12, win.innerWidth - width - 12))
    const below = anchorY + 12
    const top = below + height < win.innerHeight - 12 ? below : Math.max(12, anchorY - height - 12)
    popover.style.left = `${left}px`
    popover.style.top = `${top}px`
    draft = { target, popover }
    textarea.focus()
  }

  /** 细内联元素（括号里的强调字词）往上收一层，得到的框更像用户想标的对象。 */
  const normalizeTarget = (element: any): any => {
    if (!element || element.nodeType !== 1) return null
    if (element === doc.documentElement) return null
    let current = element
    while (current && current.nodeType === 1 && ['SPAN', 'B', 'I', 'EM', 'STRONG', 'SMALL'].includes(String(current.tagName)) && current.parentElement && current.getBoundingClientRect().width < 60) {
      current = current.parentElement
    }
    return current
  }

  /** 事件是否落在标注浮层自己身上（气泡里的输入/按钮）：那些事件不能拦截。 */
  const isOverlayEvent = (event: any): boolean => {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : []
    return path.some((node: any) => node === host)
  }

  /** 悬停重算：高频 pointermove 合并到一帧，只做「取元素 + 贴边框」。 */
  const updateHover = (): void => {
    hoverFrame = 0
    if (destroyed || draft || !hoverPoint) return
    const target = normalizeTarget(hoverPoint.target)
    if (!target) {
      hideOutline()
      return
    }
    hoverElement = target
    placeOutline(target.getBoundingClientRect(), target)
  }

  const scheduleHover = (target: any): void => {
    hoverPoint = target ? { target } : null
    if (!target) {
      hideOutline()
      return
    }
    if (hoverFrame) return
    hoverFrame = global.requestAnimationFrame(updateHover)
  }

  const onPointerMove = (event: any): void => {
    if (isOverlayEvent(event)) return
    lastPointer = { x: event.clientX, y: event.clientY }
    // 按住鼠标（选文字、拖动页面）时不更新高亮，避免边框跟随拖拽闪烁。
    if (event.buttons !== 0) return
    // 标注模式下页面不响应 hover（不弹自带菜单/tooltip），高亮只由浮层画。
    event.stopPropagation()
    scheduleHover(event.target)
  }

  const onPointerDown = (event: any): void => {
    if (event.button !== 0 || isOverlayEvent(event)) return
    // 标注模式下页面只接受 hover：链接不跳转、不选文字、不触发页面自己的点击逻辑。
    event.preventDefault()
    event.stopPropagation()
    if (notePopover) {
      // 回看气泡开着时点页面：先关气泡，不直接给下一个元素加标注。
      closeNote()
      return
    }
    if (draft) {
      // 气泡还开着时点页面：先关气泡（不直接给下一个元素加标注），避免误操作。
      clearPopover()
      hideOutline()
      return
    }
    pressPoint = { x: event.clientX, y: event.clientY }
  }

  const onPointerUp = (event: any): void => {
    if (!pressPoint) return
    const start = pressPoint
    pressPoint = null
    if (event.button !== 0 || isOverlayEvent(event)) return
    event.preventDefault()
    event.stopPropagation()
    // 按住拖了就不算点击：避免用户想选文字/滚动时误标。
    if (Math.abs(event.clientX - start.x) > 6 || Math.abs(event.clientY - start.y) > 6) return
    const target = normalizeTarget(event.target)
    if (!target) return
    hoverElement = target
    const box = target.getBoundingClientRect()
    placeOutline(box, target)
    // 这个元素已经标过了：点它先回看之前的备注，而不是又开一个空输入框。
    const existing = items.find((item) => item.element === target)
    if (existing) {
      showNote(existing)
      return
    }
    openPopover(target, { left: box.left, top: box.top, width: box.width, height: box.height }, { x: event.clientX, y: event.clientY })
  }

  /** click / dblclick 仍然会被浏览器合成并派发给页面：统一拦下来。 */
  const onSwallowClick = (event: any): void => {
    if (isOverlayEvent(event)) return
    event.preventDefault()
    event.stopPropagation()
  }

  const onPointerLeave = (event: any): void => {
    if (draft) return
    if (event && event.relatedTarget) return
    hideOutline()
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    if (frame) {
      try {
        win.cancelAnimationFrame(frame)
      } catch {
        // ignore
      }
      frame = 0
    }
    if (hoverFrame) {
      try {
        win.cancelAnimationFrame(hoverFrame)
      } catch {
        // ignore
      }
      hoverFrame = 0
    }
    win.removeEventListener('pointermove', onPointerMove, true)
    win.removeEventListener('pointerdown', onPointerDown, true)
    win.removeEventListener('pointerup', onPointerUp, true)
    win.removeEventListener('click', onSwallowClick, true)
    win.removeEventListener('dblclick', onSwallowClick, true)
    win.removeEventListener('pointerout', onPointerLeave, true)
    win.removeEventListener('contextmenu', onSwallowClick, true)
    win.removeEventListener('keydown', onKeyDown, true)
    win.removeEventListener('scroll', onViewportChange, true)
    win.removeEventListener('resize', onViewportChange, true)
    try {
      pageCursor.remove()
    } catch {
      // 页面已跳转。
    }
    try {
      host.remove()
    } catch {
      // 页面已跳转。
    }
    if (global[KEY] && global[KEY] !== handle) global[KEY] = null
  }

  const onKeyDown = (event: any): void => {
    if (event.key !== 'Escape') return
    if (notePopover) {
      event.preventDefault()
      event.stopPropagation()
      closeNote()
      return
    }
    if (draft) return
    event.preventDefault()
    event.stopPropagation()
    destroy()
    try {
      if (bridge && bridge.cancel) bridge.cancel()
    } catch {
      // 通道断开时页面已经恢复可用，足够。
    }
  }

  const onViewportChange = (): void => {
    scheduleMarkers()
    // 滚动/缩放后元素的视口矩形变了：高亮框跟上去。
    if (hoverElement && !draft && hoverElement.getBoundingClientRect) {
      const box = hoverElement.getBoundingClientRect()
      if (box.width > 0 && box.height > 0) placeOutline(box, hoverElement)
      else hideOutline()
    }
    // 滚动会把指针下的元素换掉：按最后一次指针位置重算（宿主指针穿透，elementFromPoint 可信）。
    if (!draft && lastPointer && doc.elementFromPoint) {
      const found = doc.elementFromPoint(lastPointer.x, lastPointer.y)
      if (found) scheduleHover(found)
    }
  }

  const handle: OverlayHandle & { config: BrowserAnnotationScriptConfig } = {
    config,
    focus: (id: string) => {
      const marker = markerLayer.querySelector(`[data-annotation-id="${id}"]`)
      if (!marker) return
      marker.classList.remove('flash')
      // 重新触发动画：强制一次样式回流。
      void marker.offsetWidth
      marker.classList.add('flash')
    },
    remove: (id: string) => {
      for (let index = items.length - 1; index >= 0; index -= 1) {
        if (items[index].id !== id) continue
        items.splice(index, 1)
      }
      const marker = markerLayer.querySelector(`[data-annotation-id="${id}"]`)
      if (marker) marker.remove()
      positionMarkers()
    },
    destroy,
  }

  // 浮层自己不吃指针事件（pointer-events: none）：页面元素就是事件目标，
  // 高亮不需要每帧 elementFromPoint，也就没有命中测试引起的抖动。
  win.addEventListener('pointermove', onPointerMove, true)
  win.addEventListener('pointerdown', onPointerDown, true)
  win.addEventListener('pointerup', onPointerUp, true)
  win.addEventListener('click', onSwallowClick, true)
  win.addEventListener('dblclick', onSwallowClick, true)
  win.addEventListener('pointerout', onPointerLeave, true)
  win.addEventListener('contextmenu', onSwallowClick, true)
  win.addEventListener('keydown', onKeyDown, true)
  win.addEventListener('scroll', onViewportChange, true)
  win.addEventListener('resize', onViewportChange, true)
  // 标注光标用页面级规则注入：浮层不吃事件，光标就不会来自浮层。
  const pageCursor = doc.createElement('style')
  pageCursor.setAttribute('data-wb-annotation-cursor', '')
  pageCursor.textContent = `html, html * { cursor: ${markerCursor} !important; }`
  ;(doc.head || doc.documentElement).appendChild(pageCursor)
  doc.documentElement.appendChild(host)
  global[KEY] = handle
  // 恢复主进程里已有的标注：重新进入标注模式后，之前的编号标记依然在，点一下能回看备注。
  for (const saved of config.existing ?? []) {
    if (!saved || !saved.id || items.some((item) => item.id === saved.id)) continue
    let element: any = null
    if (saved.selector) {
      try {
        element = doc.querySelector(saved.selector)
      } catch {
        element = null
      }
    }
    items.push({ id: saved.id, selector: saved.selector, tag: saved.tag, text: saved.text, note: saved.note, rect: saved.rect, element })
    addMarker(saved, items.length)
  }
  return 'ready'
}

/** 定位目标：选择器只是候选，tag / text 用于校验它是否还指向同一个元素。 */
export interface BrowserAnnotationLocateTarget {
  annotationId: string
  selector: string
  /** 标注时的元素标签名（小写）与文字片段：校验选择器是否还落在同一个元素上。 */
  tag?: string
  text?: string
  /** 页面坐标矩形（文档纵向坐标，含滚动偏移）。 */
  rect: { x: number; y: number; width: number; height: number }
  accent: string
}

/**
 * 定位一条已有标注（页面主世界）。
 *
 * 不依赖标注模式是否还开着：自己注入一层 2.2s 后自毁的高亮框，
 * 先把元素滚到视口中间再脉冲闪烁，用户才能真的看到“在哪儿”。
 */
export function locateBrowserAnnotation(target: BrowserAnnotationLocateTarget): string {
  const global = globalThis as unknown as {
    document: any
    window: any
    __wbBrowserAnnotationOverlay?: { focus?: (id: string) => void } | null
  }
  const doc = global.document
  const win = global.window
  if (!doc || !win) return 'destroyed'
  // 标注模式还开着：让已有编号标记也闪一下。
  try {
    global.__wbBrowserAnnotationOverlay?.focus?.(target.annotationId)
  } catch {
    // 旧实例失效：不影响下面的临时高亮。
  }

  const normalizeText = (value: any): string =>
    String(value || '')
      .replace(/\s+/g, ' ')
      .trim()
  const wantedTag = String(target.tag || '').toLowerCase()
  const wantedText = normalizeText(target.text).slice(0, 40)

  /**
   * 选择器选到的元素必须「长得还像」当初那一个，否则就当成页面结构变了：
   * 标签名不同、或当时有文字而现在文字对不上，都会把高亮画到别的元素上（用户看到的“定位错了”）。
   */
  const looksLikeSameElement = (candidate: any): boolean => {
    if (!candidate || candidate.nodeType !== 1) return false
    if (wantedTag && String(candidate.tagName || '').toLowerCase() !== wantedTag) return false
    if (!wantedText) return true
    const current = normalizeText(candidate.innerText || candidate.textContent)
    return current.startsWith(wantedText) || current.includes(wantedText)
  }

  let element: any = null
  if (target.selector) {
    try {
      const candidates = Array.prototype.slice.call(doc.querySelectorAll(target.selector))
      if (candidates.length === 1 && looksLikeSameElement(candidates[0])) element = candidates[0]
      else if (candidates.length > 1) element = candidates.find((candidate: any) => looksLikeSameElement(candidate)) ?? null
    } catch {
      // 选择器语法在新页面上可能已无效。
    }
  }
  if (element && element.scrollIntoView) {
    try {
      element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
    } catch {
      element.scrollIntoView()
    }
  }

  const host = doc.createElement('div')
  host.setAttribute('data-wb-annotation-locate', '')
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;'
  const shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : null
  const root = shadow ?? host
  const style = doc.createElement('style')
  style.textContent = `
    .box {
      position: fixed; border-radius: 8px; box-sizing: border-box;
      border: 2px solid ${target.accent};
      background: color-mix(in srgb, ${target.accent} 16%, transparent);
      animation: wb-locate 900ms cubic-bezier(0.22, 1, 0.36, 1) 2;
    }
    @keyframes wb-locate {
      0% { opacity: 0; transform: scale(0.985) }
      18% { opacity: 1; transform: scale(1) }
      100% { opacity: 0.15; transform: scale(1) }
    }
  `
  const box = doc.createElement('div')
  box.className = 'box'
  root.appendChild(style)
  root.appendChild(box)
  doc.documentElement.appendChild(host)

  const paint = (): void => {
    let rect = null
    if (element && element.isConnected !== false && element.getBoundingClientRect) {
      const live = element.getBoundingClientRect()
      if (live.width > 0 && live.height > 0) rect = live
    }
    if (!rect) {
      rect = target.rect.width > 0 && target.rect.height > 0 ? { left: target.rect.x - win.scrollX, top: target.rect.y - win.scrollY, width: target.rect.width, height: target.rect.height } : null
    }
    if (!rect) {
      box.style.display = 'none'
      return
    }
    box.style.display = 'block'
    box.style.left = `${Math.max(0, rect.left)}px`
    box.style.top = `${Math.max(0, rect.top)}px`
    box.style.width = `${Math.max(1, rect.width)}px`
    box.style.height = `${Math.max(1, rect.height)}px`
  }

  paint()
  win.addEventListener('scroll', paint, true)
  win.addEventListener('resize', paint, true)
  win.setTimeout(() => {
    win.removeEventListener('scroll', paint, true)
    win.removeEventListener('resize', paint, true)
    try {
      host.remove()
    } catch {
      // 页面已跳转。
    }
  }, 2200)
  return 'located'
}

/** 主进程注入用的脚本源码：函数体 + 参数一起下发，避免依赖任何外部变量。 */
export function buildBrowserAnnotationStartScript(config: BrowserAnnotationScriptConfig): string {
  return `(${installBrowserAnnotationOverlay.toString()})(${JSON.stringify(config)})`
}

/** 退出标注模式：移除浮层与全部标记。 */
export function buildBrowserAnnotationStopScript(): string {
  return `(() => { try { globalThis.__wbBrowserAnnotationOverlay?.destroy?.(); globalThis.__wbBrowserAnnotationOverlay = null; } catch (error) {} return true })()`
}

/** 定位一条已有标注：滚到元素并脉冲高亮（不要求标注模式还开着）。 */
export function buildBrowserAnnotationLocateScript(target: BrowserAnnotationLocateTarget): string {
  return `(${locateBrowserAnnotation.toString()})(${JSON.stringify(target)})`
}

/** 删除一条标注：标记同步移除。 */
export function buildBrowserAnnotationRemoveScript(annotationId: string): string {
  return `(() => { try { globalThis.__wbBrowserAnnotationOverlay?.remove?.(${JSON.stringify(annotationId)}); } catch (error) {} return true })()`
}
