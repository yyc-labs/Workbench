import { Ban, Bot, Check, ChevronDown, Paperclip, RefreshCw, Save, Send, Settings2, Terminal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getAiRuntimeProfileCli, getAiRuntimeProfileLabel } from '../../../shared/aiRuntimeProfiles'
import type { RequirementSourceTarget } from '../../../shared/requirement/requirementSources'
import type { AiRuntimeProfile } from '../../../shared/types'
import type { RequirementGenerationSource } from '../../../shared/types/requirement'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, useDropdownLayer } from '../../components/ui/dropdown'
import { Tooltip } from '../../components/ui/tooltip'
import type { InterpolationValues } from '../../i18n/messages'
import { PROJECT_PATH_DRAG_MIME, readProjectPathsFromDataTransfer } from '../code/code.treeDrag'
import { FolderFileSearchPopover } from '../code/FolderFileSearchPopover'
import { RequirementComposerAttachments } from './RequirementComposerAttachments'
import type { RequirementPathReference } from './requirement.imagePaste'
import { pasteRequirementImage, toRequirementPathReference } from './requirement.imagePaste'
import type { InlineRefColorKey } from './requirement.inlineRef'
import { inlineRefChip, inlineRefColorKeys, inlineRefFullPath, inlineRefIconKey, parseInlineRefs, requirementFileLink, toRequirementPrompt } from './requirement.inlineRef'
import { REF_ICON_KEYS, REF_ICONS } from './requirement.refIcons'
import type { ComposerChipBuilder } from './requirement.richInput'
import {
  COMPOSER_CHIP_ATTRIBUTE,
  clearComposer,
  composerCaretOffset,
  composerCaretRect,
  composerChipElements,
  composerChipRange,
  composerOffsetFromPoint,
  insertComposerChip,
  insertComposerText,
  moveComposerChip,
  removeComposerChip,
  serializeComposer,
  setComposerCaret,
  setComposerMarkdown,
} from './requirement.richInput'
import type { ComposerCommitKind, ComposerHistory } from './requirementComposerHistory'
import { commitComposerHistory, createComposerHistory, redoComposerHistory, undoComposerHistory } from './requirementComposerHistory'
import type { RequirementComposeDraft } from './requirementPage.draft'
import { clearComposerDraft, readComposerDraft, writeComposerDraft } from './requirementPage.draft'

const COMPOSER_MAX_HEIGHT = 200
const COMPOSER_MIN_LINES = 2
const LINE_HEIGHT = 22
/** 与 FolderFileSearchPopover 的 POPOVER_MAX_HEIGHT 对齐：上方够放就贴着按钮上沿展开，不够再退回视口顶部。 */
const FILE_SEARCH_POPOVER_HEIGHT = 380
const FILE_SEARCH_POPOVER_GAP = 8
/** 输入停手后再落盘草稿，避免每次按键都写 localStorage。 */
const DRAFT_PERSIST_DEBOUNCE_MS = 400
/** 超过这个长度的粘贴不再逐段插入，改走异步整体重建（浏览器按行建节点 + 全量序列化在万字级就会明显卡顿）。 */
const BULK_PASTE_TEXT_LIMIT = 5000
/** 通道胶囊的 tip 要即时出现，比 Tooltip 默认 180ms 更快。 */
const SOURCE_TIP_DELAY_MS = 80

const SOURCE_OPTIONS: RequirementGenerationSource[] = ['model', 'cli', 'none']

/** 连续打字在这么短间隔内算一步撤销，超过就另起一步（太长会把一句话拆得太碎）。 */
const TYPING_MERGE_MS = 900

/** 光标取指针命中元素的 cursor，胶囊才几十像素，一滑出输入框就变回箭头，所以拖拽期间在根节点上全局锁住 grabbing。 */
const REF_DRAG_ROOT_CLASS = 'requirement-composer-ref-dragging'

function markRefDragging(active: boolean): void {
  document.documentElement.classList.toggle(REF_DRAG_ROOT_CLASS, active)
}

type RequirementComposerProps = {
  /** 草稿按项目持久化：同一仓库切走再回来，输入一半的内容还在。 */
  projectId: string
  /** 项目根路径，缺失时禁用图片粘贴与工作区文件引用。 */
  projectPath?: string
  /** 工作区文件搜索弹层的标题占位用项目名。 */
  projectName?: string
  /** 生成通道偏好（模型直连 / 本机 Agent），持久化在全局 config。 */
  source: RequirementGenerationSource
  /** 两条通道实际会命中的配置（模型名 / Agent 命令），让胶囊说清「这次用哪个」。 */
  sourceTargets: Record<RequirementGenerationSource, RequirementSourceTarget>
  generating: boolean
  onSourceChange: (source: RequirementGenerationSource) => void
  /** 本机 Agent 通道可选的 AI 运行配置档（设置页 / 项目启动用的是同一份）。 */
  agentProfiles: AiRuntimeProfile[]
  /** 当前会命中的配置档 id：项目启动配置优先，其次全局默认。 */
  agentProfileId: string
  /** 选档写回项目的 AI 启动配置，所以选一次，启动和生成都跟着换。 */
  onAgentProfileChange?: (profileId: string) => void
  /** 胶囊只读，要改配置就跳到对应的设置分区。 */
  onOpenSourceSettings?: (source: RequirementGenerationSource) => void
  onCompose: (draft: RequirementComposeDraft) => void
  /** 编辑态（正文填的是某条现有需求）：发送键换成保存，正文不再写进项目草稿。 */
  editing?: boolean
  /** 生成进行中给出取消入口：主进程掐通道，发出去的文本由页面回填输入框。 */
  onCancelGenerate?: () => void
  /** 命令式把一串正文填进输入框（编辑回填 / 取消退回 / 队列取回），token 变化即生效。 */
  restoreRequest?: { text: string; token: number } | null
  /** 正文变化上报给页面，队列暂存要知道输入框现在装着什么。 */
  onTextChange?: (text: string) => void
  /** 点击路径引用标识：在左侧文件树高亮定位，文件同时在中间查看区打开。 */
  onActivateReference?: (reference: RequirementPathReference) => void
  t: (key: string, values?: InterpolationValues) => string
}

/**
 * 录入输入框：contenteditable，正文就是「文字 + 胶囊」两串东西。
 * 胶囊是 `contenteditable=false` 的原子节点，宽度只等于它自己显示的内容（图标 + 末段名 + 上色后缀），
 * 节点上带着那段标准 Markdown，序列化时原样写回，所以落盘格式仍是 `[路径](路径)` / `![](./x.png)`。
 */
export function RequirementComposer({
  projectId,
  projectPath,
  projectName,
  source,
  sourceTargets,
  generating,
  onSourceChange,
  agentProfiles,
  agentProfileId,
  onAgentProfileChange,
  onOpenSourceSettings,
  onCompose,
  editing,
  onCancelGenerate,
  restoreRequest,
  onTextChange,
  onActivateReference,
  t,
}: RequirementComposerProps) {
  const [history, setHistory] = useState<ComposerHistory>(() => createComposerHistory())
  const body = history.present.text
  const [pasting, setPasting] = useState(false)
  const [bulkPasting, setBulkPasting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [fileSearchAt, setFileSearchAt] = useState<{ bottomY?: number; x: number; y?: number } | null>(null)
  const [dropCaret, setDropCaret] = useState<{ height: number; left: number; top: number } | null>(null)
  // 选中「本机 Agent」后再点它 = 换本次要用的 AI 运行配置档。
  const [agentMenuOpen, setAgentMenuOpen] = useState(false)
  const agentTriggerRef = useRef<HTMLButtonElement | null>(null)
  const agentMenuRef = useRef<HTMLDivElement | null>(null)
  const attachButtonRef = useRef<HTMLButtonElement | null>(null)
  const editorRef = useRef<HTMLDivElement | null>(null)
  const fieldRef = useRef<HTMLDivElement | null>(null)
  const iconTemplateRef = useRef<HTMLDivElement | null>(null)
  const persistTimerRef = useRef<number | null>(null)
  const caretRef = useRef(0)
  const dragRef = useRef<{ element: HTMLElement; index: number; pointerId: number } | null>(null)
  const dropIndexRef = useRef<number | null>(null)
  const lastCommitRef = useRef<{ at: number; kind: ComposerCommitKind }>({ at: 0, kind: 'token' })
  const historyRef = useRef(history)
  historyRef.current = history
  const bodyRef = useRef(body)
  bodyRef.current = body

  const tokens = useMemo(() => parseInlineRefs(body), [body])
  const refColors = useMemo<InlineRefColorKey[]>(() => inlineRefColorKeys(tokens), [tokens])
  const canSend = body.trim().length > 0 && !generating && !pasting

  // 下拉贴着胶囊下沿（放不下自动朝上翻），宽度按内容而不是胶囊那点宽度。
  const { layout: agentMenuLayout } = useDropdownLayer({ open: agentMenuOpen, onClose: () => setAgentMenuOpen(false), triggerRef: agentTriggerRef, contentRef: agentMenuRef, gap: 6, matchTriggerWidth: false, minWidth: 236, preferredMaxHeight: 300 })
  // 弹层外壳是 overflow-hidden 的（圆角裁切），所以滚动只能放在内层列表上，内层能占多高要量出来。
  const [agentMenuListHeight, setAgentMenuListHeight] = useState(0)

  useEffect(() => {
    if (!agentMenuOpen) return
    const surface = agentMenuRef.current
    const list = surface?.querySelector('[data-agent-menu-list]')
    if (!(surface instanceof HTMLElement) || !(list instanceof HTMLElement)) return
    const measure = () => {
      const style = window.getComputedStyle(surface)
      const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
      const others = Array.from(surface.children).reduce((total, child) => (child === list ? total : total + (child as HTMLElement).offsetHeight), 0)
      setAgentMenuListHeight(Math.max(0, surface.clientHeight - padding - others))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    return () => observer.disconnect()
  }, [agentMenuOpen])

  /** 图标只能由 React 渲染（lucide 组件），命令式建胶囊时从隐藏模板里 clone 同一份。 */
  const buildChip = useCallback<ComposerChipBuilder>((token) => {
    const chip = document.createElement('span')
    chip.className = 'requirement-composer-ref'
    chip.contentEditable = 'false'
    // 关掉原生拖拽：整枚胶囊的搬家由 pointer 事件接管，路径文字不该被拖进 dataTransfer。
    chip.draggable = false
    chip.setAttribute(COMPOSER_CHIP_ATTRIBUTE, token.text)
    chip.setAttribute('title', inlineRefFullPath(token))
    const icon = iconTemplateRef.current?.querySelector(`[data-ref-icon="${inlineRefIconKey(token)}"] svg`)
    if (icon) chip.appendChild(icon.cloneNode(true))
    const { name, suffix } = inlineRefChip(token)
    const nameElement = document.createElement('span')
    nameElement.className = 'requirement-composer-ref-name'
    nameElement.textContent = name
    chip.appendChild(nameElement)
    if (suffix) {
      const suffixElement = document.createElement('span')
      suffixElement.className = 'requirement-composer-ref-suffix'
      suffixElement.textContent = suffix
      chip.appendChild(suffixElement)
    }
    return chip
  }, [])

  const editingRef = useRef(Boolean(editing))
  editingRef.current = Boolean(editing)
  const onTextChangeRef = useRef(onTextChange)
  onTextChangeRef.current = onTextChange

  const schedulePersist = useCallback(
    (text: string) => {
      // 编辑态的正文属于那条需求而不是项目草稿（原草稿已被页面挪进队列），不能覆盖落盘。
      if (editingRef.current) return
      if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current)
      persistTimerRef.current = window.setTimeout(() => {
        persistTimerRef.current = null
        writeComposerDraft(projectId, { text })
      }, DRAFT_PERSIST_DEBOUNCE_MS)
    },
    [projectId],
  )

  /**
   * 记一步改动。打字按停手时间合并成一步（Ctrl+Z 一次退一段），标识插入/删除/搬移单独成步；
   * 栈必须自己管，因为标识是命令式改 DOM 插拔的，浏览器的撤销环不保证认账。
   */
  const commit = useCallback(
    (snapshot: { caret: number; text: string }, kind: ComposerCommitKind) => {
      const now = Date.now()
      const merge = kind === 'typing' && lastCommitRef.current.kind === 'typing' && now - lastCommitRef.current.at < TYPING_MERGE_MS
      lastCommitRef.current = { at: now, kind }
      setHistory((prev) => commitComposerHistory(prev, snapshot, { kind, merge }))
      schedulePersist(snapshot.text)
    },
    [schedulePersist],
  )

  /** 输入框 DOM 是正文的真身：改完之后把正文与光标读回来记一步。 */
  const capture = (kind: ComposerCommitKind, caret?: number) => {
    const element = editorRef.current
    if (!element) return
    const text = serializeComposer(element)
    const next = Math.min(Math.max(caret ?? composerCaretOffset(element) ?? text.length, 0), text.length)
    caretRef.current = next
    commit({ caret: next, text }, kind)
  }

  /** 快照 → DOM：撤销/重做与草稿恢复共用（胶囊按正文重新解析重建）。 */
  const applyText = (text: string, caret: number, focus: boolean) => {
    const element = editorRef.current
    if (!element) return
    setComposerMarkdown(element, text, buildChip)
    const at = Math.min(Math.max(caret, 0), text.length)
    caretRef.current = at
    if (focus) element.focus({ preventScroll: true })
    setComposerCaret(element, at)
  }

  // 换项目时重载草稿（撤销栈跟着重置）；同一项目内的重渲染不会覆盖用户正在输入的内容。
  useEffect(() => {
    const saved = readComposerDraft(projectId)?.text ?? ''
    setHistory(createComposerHistory({ caret: saved.length, text: saved }))
    lastCommitRef.current = { at: 0, kind: 'token' }
    const element = editorRef.current
    if (element) setComposerMarkdown(element, saved, buildChip)
    caretRef.current = saved.length
    setDragging(false)
    setFileSearchAt(null)
    dragRef.current = null
    setDropCaret(null)
    markRefDragging(false)
    setAgentMenuOpen(false)
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
    }
  }, [projectId, buildChip])

  // 页面命令式回填（编辑回填 / 取消退回 / 队列取回）：token 变一次填一次，记进步骤后可以 Ctrl+Z 退回去。
  const restoreTokenRef = useRef(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: applyText/commit 每次渲染都会重建，restoreRequest 的 token 才是触发条件
  useEffect(() => {
    if (!restoreRequest || restoreRequest.token === restoreTokenRef.current) return
    restoreTokenRef.current = restoreRequest.token
    applyText(restoreRequest.text, restoreRequest.text.length, true)
    commit({ caret: restoreRequest.text.length, text: restoreRequest.text }, 'token')
  }, [commit, restoreRequest])

  // 正文变化上报页面：队列暂存与编辑态退出要确认输入框现在装着什么。
  useEffect(() => {
    onTextChangeRef.current?.(body)
  }, [body])

  // 高度跟随内容（含从草稿恢复的那次），超过上限输入框自己滚动。
  // biome-ignore lint/correctness/useExhaustiveDependencies: body 是重算高度的触发条件，不是读取值
  useEffect(() => {
    const element = editorRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(Math.max(element.scrollHeight, LINE_HEIGHT * COMPOSER_MIN_LINES), COMPOSER_MAX_HEIGHT)}px`
  }, [body])

  // 记住最后一次光标位置：粘贴图片、回形针弹层都会让输入框失焦，插入点得靠它找回来。
  useEffect(() => {
    const handler = () => {
      const element = editorRef.current
      if (!element || document.activeElement !== element) return
      const offset = composerCaretOffset(element)
      if (offset !== null) caretRef.current = offset
    }
    document.addEventListener('selectionchange', handler)
    return () => {
      document.removeEventListener('selectionchange', handler)
      // 拖拽中途换页/卸载时 pointerup 不会走到，别把全局 grabbing 留在 documentElement 上。
      markRefDragging(false)
    }
  }, [])

  /** 在指定下标插一串标识；没给下标就插到上一次光标处，多枚之间补一个空格。 */
  const insertRefs = (mds: readonly string[], at?: number) => {
    const element = editorRef.current
    if (!element || mds.length === 0) return
    let cursor = Math.min(Math.max(at ?? caretRef.current, 0), bodyRef.current.length)
    mds.forEach((md, index) => {
      if (index > 0) cursor = insertComposerText(element, cursor, ' ')
      cursor = insertComposerChip(element, cursor, md, buildChip)
    })
    element.focus({ preventScroll: true })
    setComposerCaret(element, cursor)
    capture('token', cursor)
  }

  const addPathReferences = (rawPaths: readonly string[], kind?: 'file' | 'directory', at?: number) => {
    const refs = rawPaths
      .map((raw) => toRequirementPathReference(raw, kind))
      .filter((reference): reference is RequirementPathReference => reference !== null)
      .map((reference) => requirementFileLink(reference.relativePath, reference.kind))
      .filter(Boolean)
    if (refs.length === 0) return
    insertRefs(refs, at)
  }

  const removeRefAt = (index: number) => {
    const element = editorRef.current
    if (!element || !removeComposerChip(element, index)) return
    capture('token')
  }

  const submitDraft = () => {
    const trimmed = body.trim()
    if (!trimmed || generating) return
    // 发出去就是一张卡，撤销栈跟着清空，别让用户 Ctrl+Z 把已提交的内容捞回来。
    setHistory(createComposerHistory())
    lastCommitRef.current = { at: 0, kind: 'token' }
    clearComposerDraft(projectId)
    setAgentMenuOpen(false)
    const element = editorRef.current
    if (element) clearComposer(element)
    caretRef.current = 0
    element?.focus({ preventScroll: true })
    // 图片标识不进 AI 描述（模型看不到图），路径标识退化成纯路径；正文原样落盘，渲染时才成链接/图片。
    onCompose({ contentMd: trimmed, prompt: toRequirementPrompt(body) })
  }

  /** Ctrl+Z / Ctrl+Shift+Z：正文与光标一起回退，标识操作也是一步。 */
  const handleHistoryKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey)) return false
    const key = event.key.toLowerCase()
    if (key !== 'z' && key !== 'y') return false
    event.preventDefault()
    const current = historyRef.current
    const next = key === 'y' || event.shiftKey ? redoComposerHistory(current) : undoComposerHistory(current)
    if (next === current) return true
    lastCommitRef.current = { at: 0, kind: 'token' }
    setHistory(next)
    schedulePersist(next.present.text)
    applyText(next.present.text, next.present.caret, true)
    return true
  }

  // 粘贴：图片异步落盘成标识；大段文本先亮「正在粘贴…」再让出一帧整体替换，避免同步长任务卡死整窗。
  const insertPastedText = (text: string) => {
    if (text.length <= BULK_PASTE_TEXT_LIMIT) {
      document.execCommand('insertText', false, text)
      capture('typing')
      return
    }
    void insertBulkText(text)
  }

  const insertBulkText = async (text: string) => {
    setBulkPasting(true)
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    try {
      const element = editorRef.current
      if (!element) return
      const at = Math.min(Math.max(caretRef.current, 0), bodyRef.current.length)
      const merged = `${bodyRef.current.slice(0, at)}${text}${bodyRef.current.slice(at)}`
      applyText(merged, at + text.length, true)
      commit({ caret: at + text.length, text: merged }, 'token')
    } finally {
      setBulkPasting(false)
    }
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault()
    const items = Array.from(event.clipboardData.items)
    const plain = event.clipboardData.getData('text/plain')
    const hasImageItem = items.some((item) => item.type.startsWith('image/'))
    const hasText = Boolean(plain) || items.some((item) => item.type.startsWith('text/'))

    // 带文字的一律按文本粘贴：剪贴板常顺带位图格式（Office 复制等），同步编码整张位图会卡死整窗。
    if (projectPath && (hasImageItem || !hasText)) {
      const at = caretRef.current
      setPasting(true)
      const nativeEvent = event.nativeEvent
      // 让出一帧，占位文案先画出来，再做位图编码与落盘。
      window.setTimeout(() => {
        void pasteRequirementImage(projectPath, nativeEvent)
          .then((reference) => {
            if (reference) insertRefs([reference], at)
            else if (plain) void insertBulkText(plain)
          })
          .catch(() => {
            // 落盘失败时保持原样，用户可重试
          })
          .finally(() => setPasting(false))
      }, 0)
      return
    }

    if (!plain) return
    insertPastedText(plain)
  }

  // 从左侧文件树拖入：落点命中哪儿就插在哪儿（命中不了退回上一次光标）。
  const handleDropPaths = (event: React.DragEvent<HTMLDivElement>) => {
    setDragging(false)
    const paths = readProjectPathsFromDataTransfer(event.dataTransfer)
    if (paths.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    const element = editorRef.current
    const at = element ? composerOffsetFromPoint(element, event.clientX, event.clientY) : null
    addPathReferences(paths, undefined, at ?? undefined)
  }

  const updateDropCaret = (index: number) => {
    const element = editorRef.current
    const host = fieldRef.current ?? element
    if (!element || !host) return
    setDropCaret(composerCaretRect(element, index, host))
  }

  /** 按住胶囊 = 整枚搬家：光标本来就走不进胶囊内部，这里只负责拖拽与指示线。 */
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!projectPath || event.button !== 0) return
    const element = editorRef.current
    if (!element) return
    const chip = (event.target as Element).closest(`[${COMPOSER_CHIP_ATTRIBUTE}]`)
    if (!(chip instanceof HTMLElement) || !element.contains(chip)) return
    const index = composerChipElements(element).indexOf(chip)
    if (index < 0) return
    event.preventDefault()
    element.focus({ preventScroll: true })
    chip.setPointerCapture(event.pointerId)
    dragRef.current = { element: chip, index, pointerId: event.pointerId }
    chip.classList.add('is-dragging')
    markRefDragging(true)
    const range = composerChipRange(element, index)
    dropIndexRef.current = range?.start ?? null
    if (range) updateDropCaret(range.start)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const element = editorRef.current
    if (!drag || !element || event.pointerId !== drag.pointerId) return
    const index = composerOffsetFromPoint(element, event.clientX, event.clientY)
    if (index === null || index === dropIndexRef.current) return
    dropIndexRef.current = index
    updateDropCaret(index)
  }

  const finishChipDrag = (event: React.PointerEvent<HTMLDivElement>, shouldApply: boolean) => {
    const drag = dragRef.current
    dragRef.current = null
    dropIndexRef.current = null
    setDropCaret(null)
    markRefDragging(false)
    drag?.element.classList.remove('is-dragging')
    if (!drag) return
    try {
      drag.element.releasePointerCapture(event.pointerId)
    } catch {
      // 指针已释放
    }
    const element = editorRef.current
    if (!element || !shouldApply) return
    const index = composerOffsetFromPoint(element, event.clientX, event.clientY)
    if (index === null) return
    if (!moveComposerChip(element, drag.index, index)) return
    const movedTo = composerChipElements(element).indexOf(drag.element)
    const range = movedTo < 0 ? null : composerChipRange(element, movedTo)
    capture('token', range?.end ?? index)
  }

  const toggleFileSearch = () => {
    if (fileSearchAt) {
      setFileSearchAt(null)
      return
    }
    const rect = attachButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    // 输入框贴在卡片底部，所以优先让弹层下沿贴着按钮上沿（内容变高时向上生长，不会盖住输入框）；
    // 上方空间放不下整块弹层时改按视口顶部定位。
    const bottomY = rect.top - FILE_SEARCH_POPOVER_GAP
    setFileSearchAt({ x: rect.left, ...(bottomY >= FILE_SEARCH_POPOVER_HEIGHT ? { bottomY } : { y: FILE_SEARCH_POPOVER_GAP }) })
  }

  const activateLabel = t('requirement.composer.activatePath')

  /** 只有「本机 Agent」被选中且配了配置档，这颗胶囊才兼作换档入口（点别的通道仍是切通道）。 */
  const canPickAgentProfile = source === 'cli' && Boolean(onAgentProfileChange) && agentProfiles.length > 0

  /** 悬浮说清「这条通道会命中哪个配置」，未配置时直接讲缺什么，省得点了才知道失败。 */
  const sourceTip = (option: RequirementGenerationSource, target: RequirementSourceTarget) => {
    const channel = t(`requirement.composer.source.${option}`)
    if (option === 'none') return `${channel} · ${t('requirement.composer.sourceNoneHint')}`
    if (!target.configured) return `${channel} · ${t(`requirement.composer.sourceMissing.${option}`)}`
    const text = [channel, target.value, target.detail].filter(Boolean).join(' · ')
    return option === 'cli' && canPickAgentProfile ? `${text} · ${t('requirement.composer.agentMenuAction')}` : text
  }

  /** 已选中的「本机 Agent」再点 = 换配置档；点未选中的通道 = 切通道。 */
  const handleSourcePill = (option: RequirementGenerationSource) => {
    if (option === 'cli' && canPickAgentProfile) {
      setAgentMenuOpen((prev) => !prev)
      return
    }
    setAgentMenuOpen(false)
    onSourceChange(option)
  }

  const placeholder = pasting ? t('requirement.quickSavingImage') : bulkPasting ? t('requirement.quickPastingText') : generating ? t('requirement.composer.generatingHint') : dragging ? t('requirement.composer.dropHint') : editing ? t('requirement.composer.editingPlaceholder') : t('requirement.quickBodyPlaceholder')

  return (
    <section
      aria-label={t('requirement.composer.dropTarget')}
      className="shrink-0 p-3"
      onDragOver={
        projectPath
          ? (event) => {
              if (!Array.from(event.dataTransfer.types).includes(PROJECT_PATH_DRAG_MIME)) return
              event.preventDefault()
              event.stopPropagation()
              setDragging(true)
            }
          : undefined
      }
      onDragLeave={projectPath ? () => setDragging(false) : undefined}
      onDrop={projectPath ? handleDropPaths : undefined}
    >
      <div className={`quiet-control flex flex-col gap-2 rounded-[18px] border px-3 py-2.5 transition-colors ${dragging ? 'border-[color:var(--color-primary)]/60 bg-[color:var(--color-primary)]/8' : 'border-[color:var(--color-border)]'}`}>
        <RequirementComposerAttachments
          activateLabel={activateLabel}
          colorKeys={refColors}
          hint={projectPath ? t('requirement.composer.insertHint') : undefined}
          projectPath={projectPath ?? ''}
          refs={tokens}
          onActivate={onActivateReference}
          onRemove={(_token, index) => removeRefAt(index)}
          removeLabel={t('requirement.composer.removePath')}
        />
        <div ref={fieldRef} className="requirement-composer-field">
          {/* lucide 图标模板：隐藏渲染一次，命令式建的胶囊从这儿 clone，保证图标只有一份来源。 */}
          <div ref={iconTemplateRef} aria-hidden className="requirement-composer-icon-template">
            {REF_ICON_KEYS.map((iconKey) => {
              const Icon = REF_ICONS[iconKey]
              return (
                <span key={iconKey} data-ref-icon={iconKey}>
                  <Icon />
                </span>
              )
            })}
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: 正文里要放原子胶囊节点，textarea 装不下（标识宽度会被路径字符撑开） */}
          <div
            ref={editorRef}
            role="textbox"
            aria-multiline="true"
            aria-label={t('requirement.composer.dropTarget')}
            tabIndex={0}
            contentEditable={!pasting && !bulkPasting}
            suppressContentEditableWarning
            data-placeholder={placeholder}
            className={`requirement-composer-input${body.length === 0 ? ' is-empty' : ''} w-full text-sm leading-[22px]`}
            style={{ minHeight: LINE_HEIGHT * COMPOSER_MIN_LINES, maxHeight: COMPOSER_MAX_HEIGHT }}
            onInput={() => capture('typing')}
            onKeyDown={(event) => {
              if (handleHistoryKey(event)) return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submitDraft()
              }
            }}
            onPaste={handlePaste}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(event) => finishChipDrag(event, true)}
            onPointerCancel={(event) => finishChipDrag(event, false)}
          />
          {dropCaret ? <div aria-hidden className="requirement-composer-drop-caret" style={{ height: dropCaret.height, left: dropCaret.left, top: dropCaret.top }} /> : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            {projectPath ? (
              <button
                ref={attachButtonRef}
                type="button"
                onClick={toggleFileSearch}
                title={t('requirement.composer.attachFile')}
                aria-label={t('requirement.composer.attachFile')}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              >
                <Paperclip className="h-3.5 w-3.5" />
              </button>
            ) : null}
            {SOURCE_OPTIONS.map((option) => {
              const target = sourceTargets[option]
              const active = source === option
              const isAgentPill = option === 'cli'
              return (
                <Tooltip key={option} content={sourceTip(option, target)} delayMs={SOURCE_TIP_DELAY_MS}>
                  <button
                    ref={isAgentPill ? agentTriggerRef : undefined}
                    type="button"
                    onClick={() => handleSourcePill(option)}
                    aria-pressed={active}
                    aria-haspopup={isAgentPill && canPickAgentProfile ? 'menu' : undefined}
                    aria-expanded={isAgentPill && canPickAgentProfile ? agentMenuOpen : undefined}
                    className={`inline-flex max-w-[190px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] transition-colors ${active ? 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
                  >
                    <span className="min-w-0 truncate">
                      {t(`requirement.composer.source.${option}`)}
                      {active && option !== 'none' ? ` · ${target.configured ? target.value : t('requirement.composer.sourceUnconfigured')}` : ''}
                    </span>
                    {active && isAgentPill && canPickAgentProfile ? <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${agentMenuOpen ? 'rotate-180' : ''}`} /> : null}
                    {active && !isAgentPill && <Check className="h-3 w-3 shrink-0" />}
                  </button>
                </Tooltip>
              )
            })}
            {agentMenuOpen && canPickAgentProfile
              ? createPortal(
                  <div
                    ref={agentMenuRef}
                    role="menu"
                    className={dropdownSurfaceClassName}
                    style={{
                      ...dropdownSurfaceStyle,
                      top: agentMenuLayout?.top ?? 0,
                      left: agentMenuLayout?.left ?? 0,
                      width: agentMenuLayout?.width ?? 236,
                      maxHeight: agentMenuLayout?.maxHeight ?? 300,
                    }}
                  >
                    <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.composer.agentMenuTitle')}</p>
                    <div data-agent-menu-list className="overflow-auto" style={{ maxHeight: agentMenuListHeight || undefined }}>
                      {agentProfiles.map((profile) => {
                        const selected = profile.id === agentProfileId
                        const profileCli = getAiRuntimeProfileCli(profile)
                        return (
                          <button
                            key={profile.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            onClick={() => {
                              onAgentProfileChange?.(profile.id)
                              setAgentMenuOpen(false)
                              // 选完档要能接着打字，所以把光标放回输入框上次停下的位置。
                              const element = editorRef.current
                              if (element) {
                                element.focus({ preventScroll: true })
                                setComposerCaret(element, caretRef.current)
                              }
                            }}
                            className={`flex w-full min-w-0 items-center gap-2 rounded-[13px] px-2.5 py-2 text-left text-xs transition-colors ${selected ? 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                          >
                            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[color:var(--color-accent)]">{profileCli === 'codex' ? <Terminal className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">{getAiRuntimeProfileLabel(profile)}</span>
                              <span className="mt-0.5 block truncate text-[10px] text-[color:var(--color-muted-foreground)]">{`${profile.kind === 'custom' ? t('settingsRuntime.profileKindCustom') : t('settingsRuntime.profileKindNative')} · ${profile.command || profileCli}`}</span>
                            </span>
                            {selected ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                          </button>
                        )
                      })}
                    </div>
                    <p className="px-2 pb-1 pt-1.5 text-[10px] leading-[14px] text-[color:var(--color-muted-foreground)]">{t('requirement.composer.agentMenuHint')}</p>
                  </div>,
                  document.body,
                )
              : null}
            {onOpenSourceSettings ? (
              <Tooltip content={t('requirement.composer.openSettings')} delayMs={SOURCE_TIP_DELAY_MS}>
                <button
                  type="button"
                  onClick={() => onOpenSourceSettings(source)}
                  aria-label={t('requirement.composer.openSettings')}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {generating && onCancelGenerate ? (
              <Tooltip content={t('requirement.composer.cancelGenerate')} delayMs={SOURCE_TIP_DELAY_MS}>
                <button
                  type="button"
                  onClick={onCancelGenerate}
                  aria-label={t('requirement.composer.cancelGenerate')}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                >
                  <Ban className="h-3 w-3" />
                  {t('requirement.composer.cancelGenerateShort')}
                </button>
              </Tooltip>
            ) : null}
            <button
              type="button"
              onClick={() => submitDraft()}
              disabled={!canSend}
              title={generating ? t('requirement.composer.generating') : editing ? t('requirement.composer.saveEditing') : t('requirement.composer.send')}
              aria-label={editing ? t('requirement.composer.saveEditing') : t('requirement.composer.send')}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {generating ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : editing ? <Save className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {fileSearchAt && projectPath ? (
        <FolderFileSearchPopover
          x={fileSearchAt.x}
          y={fileSearchAt.y ?? 0}
          bottomY={fileSearchAt.bottomY}
          folderRelativePath=""
          folderName={projectName || projectPath.split(/[\\/]/).pop() || projectPath}
          projectPath={projectPath}
          searchKind="file"
          onSelectResult={(node) => {
            if (!node.relativePath) return
            addPathReferences([node.relativePath], node.kind)
            setFileSearchAt(null)
            editorRef.current?.focus({ preventScroll: true })
          }}
          onContextMenu={() => {}}
          onClose={() => setFileSearchAt(null)}
        />
      ) : null}
    </section>
  )
}
