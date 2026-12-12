import { useCallback, useEffect, useRef, useState } from 'react'
import { TextSelectionContextMenu } from '../components/ui/TextSelectionContextMenu'
import { toast } from '../components/ui/toast'
import { useI18n } from '../i18n'
import { describeTextSelectionTarget, isRightGestureDrag, readDocumentTextSelection, releaseSelectionFocus, resolveTextSelectionMenuText, shouldSkipTextSelectionTarget, writeClipboardText } from '../lib/textSelectionContextMenu'

type TextSelectionMenuState = {
  x: number
  y: number
  /** 打开时就固化要复制的正文：卡片展示期间用户可能点别的把手势或选区弄丢。 */
  text: string
}

/**
 * 全局「选中页面文字」右键卡片宿主：只在右键点落在选区上时出现，提供复制。
 *
 * 优先级：在右键菜单里最高，在右键手势之下。
 * - 挂在 window 捕获阶段，比项目卡片 / 文件树 / 代码块等 React onContextMenu、以及
 *   右键手势（document 捕获）都早；命中选区就 preventDefault + stopPropagation，
 *   把事件收掉，其它右键卡片不再参与。
 * - 但右键手势为主：按下到弹出菜单之间拖过一段距离（右键滑动切页 / 开合终端）就整个放行，
 *   手势导航器拿到它该拿的 contextmenu。
 * 命中判定本身很严：必须真的点在选区行框上。输入框、代码编辑器、终端、富文本编辑器
 * 和已弹出的卡片各自有交互，直接跳过。
 */
export function TextSelectionContextMenuHost() {
  const { t } = useI18n()
  const [menu, setMenu] = useState<TextSelectionMenuState | null>(null)
  /** 右键按下的起点：靠位移区分「点一下弹卡」还是「按住滑动手势」。 */
  const rightPressRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const handleMouseDown = (event: MouseEvent) => {
      // 非右键按下直接清掉：中键/左键的轨迹与这次右键无关，避免拿旧起点误判。
      rightPressRef.current = event.button === 2 ? { x: event.clientX, y: event.clientY } : null
    }
    const handleContextMenu = (event: MouseEvent) => {
      // Ctrl/Cmd + 右键是开合侧栏的手势键，不弹文字卡片。
      if (event.ctrlKey || event.metaKey) return
      const press = rightPressRef.current
      rightPressRef.current = null
      // 键盘唤起（ContextMenu 键 / Shift+F10）没有按下轨迹，clientX/Y 也是 0。
      const keyboardInvoked = event.clientX === 0 && event.clientY === 0
      // 手势为主：拖动过就放行，交给手势导航器（它的 contextmenu 抑制逻辑照常生效）。
      if (!keyboardInvoked && isRightGestureDrag(press, { x: event.clientX, y: event.clientY })) return
      const node = event.target instanceof Element ? event.target : null
      const descriptor = describeTextSelectionTarget(node)
      if (!descriptor || shouldSkipTextSelectionTarget(descriptor)) return
      const snapshot = readDocumentTextSelection(window.getSelection())
      if (!snapshot) return
      const firstRect = snapshot.rects[0]
      const point = keyboardInvoked ? { x: firstRect.left + 1, y: firstRect.top + 1 } : { x: event.clientX, y: event.clientY }
      const text = resolveTextSelectionMenuText(snapshot, point)
      if (!text) return
      // 捕获阶段拦下发完就不再往外扩散：别的右键菜单和右键手势收不到这次 contextmenu。
      event.preventDefault()
      event.stopPropagation()
      setMenu({ x: point.x, y: point.y, text })
    }
    const handleWindowBlur = () => {
      rightPressRef.current = null
    }
    window.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('contextmenu', handleContextMenu, true)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('contextmenu', handleContextMenu, true)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [])

  // 卡片指着选中的文字，滚动或换尺寸后指向就失效了：直接收起，别让用户点到一段旧文字。
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const close = useCallback(() => setMenu(null), [])

  const copy = useCallback(() => {
    const text = menu?.text ?? ''
    setMenu(null)
    writeClipboardText(text)
    // 复制完顺手取消选中高亮与聚焦：卡片只是临时浮层，别把文字留在「选中/聚焦」态上。
    releaseSelectionFocus(window.getSelection(), document.activeElement)
    // 卡片一关就什么都没了，用一条轻提示确认「已经进剪贴板」。
    if (text) toast.success(t('common.copied'))
  }, [menu, t])

  if (!menu) return null

  return <TextSelectionContextMenu x={menu.x} y={menu.y} onCopy={copy} onClose={close} />
}
