import { useCallback, useEffect, useState } from 'react'
import { TextInputContextMenu } from '../components/ui/TextInputContextMenu'
import { describeTextInputTarget, hasPasteableContent, imageFileFromPngBase64, isTextEditingTarget, readClipboardSnapshot, readTextSelection, replaceTextSelection, requestAttachmentPaste, resolvePasteIntent, selectAllTextInput, TEXT_INPUT_ATTACHMENT_ACCEPT_ATTR } from '../lib/textInputContextMenu'

type TextInputElement = HTMLInputElement | HTMLTextAreaElement

type TextInputMenuState = {
  x: number
  y: number
  target: TextInputElement
  /** 点击点相对目标元素左上角的偏移：布局变化时据此重算坐标，卡片不会被流式重排顶掉。 */
  offsetX: number
  offsetY: number
  canCut: boolean
  canCopy: boolean
  canPaste: boolean
}

function writeClipboardText(text: string): void {
  if (!text) return
  const clipboard = navigator.clipboard
  if (!clipboard) return
  void clipboard.writeText(text).catch(() => undefined)
}

/**
 * 卡片「粘贴」落地：意图判定交给 resolvePasteIntent（与输入框自己的 Ctrl+V 保持同一优先级），
 * 图片/文件只交给声明了 data-paste-attachments 的输入框（如本地 Agent 输入框，要变成附件）；
 * 不接附件的输入框把文件路径当文本插进去。
 */
function pasteIntoElement(element: TextInputElement): void {
  const acceptsAttachments = element.hasAttribute(TEXT_INPUT_ATTACHMENT_ACCEPT_ATTR)
  const intent = resolvePasteIntent(readClipboardSnapshot(), acceptsAttachments)
  switch (intent.kind) {
    case 'filePaths':
      if (acceptsAttachments) requestAttachmentPaste(element, { images: [], filePaths: intent.filePaths })
      else replaceTextSelection(element, intent.filePaths.join('\n'))
      return
    case 'text':
      replaceTextSelection(element, intent.text)
      return
    case 'image': {
      const image = imageFileFromPngBase64(intent.imageBase64)
      if (image) requestAttachmentPaste(element, { images: [image], filePaths: [] })
      return
    }
    default:
      return
  }
}

/**
 * 全局文本输入框右键卡片宿主：所有 input/textarea 共用同一张卡片。
 * 代码编辑器、终端、富文本编辑器（各自的右键菜单）与声明退出的元素不接管；
 * 剪贴板读写走 preload 暴露的 Electron clipboard，同步且不依赖权限弹窗。
 */
export function TextInputContextMenuHost() {
  const [menu, setMenu] = useState<TextInputMenuState | null>(null)

  useEffect(() => {
    const handleContextMenu = (event: MouseEvent) => {
      // Ctrl/Cmd + 右键是开合侧栏的手势键，不弹输入框卡片。
      if (event.ctrlKey || event.metaKey) return
      const node = event.target instanceof Element ? event.target : null
      const descriptor = describeTextInputTarget(node)
      if (!node || !descriptor || !isTextEditingTarget(descriptor)) return
      const element = node as TextInputElement
      const selection = readTextSelection(element)
      const editable = !descriptor.readOnly && !descriptor.disabled
      const rect = element.getBoundingClientRect()
      // capture 阶段拦下默认行为并阻止继续冒泡：避免同一位置再弹出别的右键菜单。
      event.preventDefault()
      event.stopPropagation()
      setMenu({
        x: event.clientX,
        y: event.clientY,
        target: element,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        canCut: editable && selection.text.length > 0,
        canCopy: selection.text.length > 0,
        canPaste: editable && hasPasteableContent(readClipboardSnapshot(), element.hasAttribute(TEXT_INPUT_ATTACHMENT_ACCEPT_ATTR)),
      })
    }
    document.addEventListener('contextmenu', handleContextMenu, true)
    return () => document.removeEventListener('contextmenu', handleContextMenu, true)
  }, [])

  const target = menu?.target ?? null

  /**
   * 跟随目标元素重定位：流式输出会持续滚动/重排对话区，如果这里关掉卡片，
   * 用户刚打开就被关。目标是输入框而不是某段内容，跟着它走才对；
   * 目标从文档里消失或滚出视口时才关。
   */
  useEffect(() => {
    if (!target) return
    let frame = 0
    const reposition = () => {
      setMenu((current) => {
        if (!current) return current
        if (!current.target.isConnected) return null
        const rect = current.target.getBoundingClientRect()
        if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return null
        const x = Math.round(rect.left + current.offsetX)
        const y = Math.round(rect.top + current.offsetY)
        if (x === current.x && y === current.y) return current
        return { ...current, x, y }
      })
    }
    // 流式输出期间滚动事件很密：每帧最多量一次布局，量和没变都不重渲染。
    const scheduleReposition = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        reposition()
      })
    }
    window.addEventListener('scroll', scheduleReposition, true)
    window.addEventListener('resize', scheduleReposition)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', scheduleReposition, true)
      window.removeEventListener('resize', scheduleReposition)
    }
  }, [target])

  const close = useCallback(() => setMenu(null), [])

  if (!menu || !target) return null

  return (
    <TextInputContextMenu
      x={menu.x}
      y={menu.y}
      canCut={menu.canCut}
      canCopy={menu.canCopy}
      canPaste={menu.canPaste}
      onCut={() => {
        writeClipboardText(readTextSelection(target).text)
        replaceTextSelection(target, '')
        close()
      }}
      onCopy={() => {
        writeClipboardText(readTextSelection(target).text)
        close()
      }}
      onPaste={() => {
        pasteIntoElement(target)
        close()
      }}
      onSelectAll={() => {
        selectAllTextInput(target)
        close()
      }}
      onClose={close}
    />
  )
}
