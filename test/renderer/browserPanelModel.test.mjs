import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const {
  BROWSER_PANEL_MAX_TABS,
  anchorBrowserPanelFloatRect,
  clampBrowserPanelFloatRect,
  clampBrowserPanelDockWidth,
  createBrowserPanelTab,
  matchesBrowserPanelAccelerator,
  matchesBrowserFullscreenShortcut,
  matchesBrowserImmersiveShortcut,
  resolveBrowserPanelFullscreenLevel,
  normalizeBrowserPanelGeometry,
  normalizeBrowserPanelTabs,
  normalizeBrowserUrlInput,
  pickActiveAfterTabClose,
  reorderBrowserPanelTabs,
  resolveBrowserPanelFocusTabId,
  shouldCloseBrowserAnnotation,
  shouldFollowBrowserPanelActivity,
  resizeBrowserPanelFloatRect,
  snapBrowserPanelFloatRect,
  stepBrowserPanelGuestDrag,
} = loadTsModule('src/core/renderer/lib/browserPanelModel.ts')

const viewport = { width: 1600, height: 900 }

test('normalizeBrowserUrlInput 只放行 http(s)/yyc-workbench，并补默认协议', () => {
  assert.equal(normalizeBrowserUrlInput('  https://example.com/a?b=1  '), 'https://example.com/a?b=1')
  assert.equal(normalizeBrowserUrlInput('http://example.com'), 'http://example.com')
  assert.equal(normalizeBrowserUrlInput('example.com/docs'), 'https://example.com/docs')
  // 单段主机名补 .com；本地地址 / 带端口 / 已有后缀的不补。
  assert.equal(normalizeBrowserUrlInput('deepseek'), 'https://deepseek.com')
  assert.equal(normalizeBrowserUrlInput('github/docs'), 'https://github.com/docs')
  assert.equal(normalizeBrowserUrlInput('localhost'), 'http://localhost')
  assert.equal(normalizeBrowserUrlInput('myapp:3000'), 'http://myapp:3000')
  assert.equal(normalizeBrowserUrlInput('localhost:5173'), 'http://localhost:5173')
  assert.equal(normalizeBrowserUrlInput('127.0.0.1:3000/app'), 'http://127.0.0.1:3000/app')
  assert.equal(normalizeBrowserUrlInput('yyc-workbench://abc/index.html'), 'yyc-workbench://abc/index.html')
  assert.equal(normalizeBrowserUrlInput('javascript:alert(1)'), '')
  assert.equal(normalizeBrowserUrlInput('file:///C:/secret.txt'), '')
  assert.equal(normalizeBrowserUrlInput('   '), '')
})

test('normalizeBrowserUrlInput allowFile 只对宿主显式打开放行 file://', () => {
  assert.equal(normalizeBrowserUrlInput('file:///C:/Users/me/index.html', { allowFile: true }), 'file:///C:/Users/me/index.html')
  assert.equal(normalizeBrowserUrlInput('file:///C:/Users/me/index.html'), '')
  assert.equal(normalizeBrowserUrlInput('javascript:alert(1)', { allowFile: true }), '')
})

test('normalizeBrowserUrlInput allowFile 支持 Windows 盘符与 UNC 路径', () => {
  assert.equal(normalizeBrowserUrlInput('C:\\Users\\me\\index.html', { allowFile: true }), 'file:///C:/Users/me/index.html')
  assert.equal(normalizeBrowserUrlInput('D:/tools/project/a.html', { allowFile: true }), 'file:///D:/tools/project/a.html')
  assert.equal(normalizeBrowserUrlInput('\\\\server\\share\\a.html', { allowFile: true }), 'file://server/share/a.html')
  // 不开 allowFile 时仍是非法输入。
  assert.equal(normalizeBrowserUrlInput('C:\\Users\\me\\index.html'), '')
})

test('createBrowserPanelTab 透传 allowFile；建标签默认仍拒绝 file://', () => {
  assert.equal(createBrowserPanelTab('file:///C:/Users/me/index.html', {}, { allowFile: true }).url, 'file:///C:/Users/me/index.html')
  assert.equal(createBrowserPanelTab('file:///C:/Users/me/index.html').url, '')
})

test('createBrowserPanelTab 保留 Agent 标签的 scope/thread，供「+」建同会话标签', () => {
  const tab = createBrowserPanelTab('', { owner: 'agent', projectId: 'p1', scopeId: 'thread-1', threadId: 'thread-1' })
  assert.equal(tab.owner, 'agent')
  assert.equal(tab.projectId, 'p1')
  assert.equal(tab.scopeId, 'thread-1')
  assert.equal(tab.threadId, 'thread-1')
})

test('clampBrowserPanelFloatRect 保证最小尺寸且不越出视口留白', () => {
  const clamped = clampBrowserPanelFloatRect({ x: -400, y: -400, width: 10, height: 10 }, viewport)
  assert.ok(clamped.x >= 12)
  assert.ok(clamped.y >= 12)
  assert.ok(clamped.width >= 340)
  assert.ok(clamped.height >= 240)

  const tooBig = clampBrowserPanelFloatRect({ x: 100, y: 100, width: 5000, height: 5000 }, viewport)
  assert.ok(tooBig.width <= viewport.width - 24)
  assert.ok(tooBig.height <= viewport.height - 24)
  assert.ok(tooBig.x + tooBig.width <= viewport.width)
})

test('anchorBrowserPanelFloatRect 跟随最近的边，窗口恢复后回到原位', () => {
  // 右下角各留 12：窗口放大后仍贴右下。
  const rect = { x: 1148, y: 512, width: 440, height: 376 }
  const maximized = anchorBrowserPanelFloatRect(rect, viewport, { width: 2400, height: 1300 })
  assert.deepEqual(maximized, { x: 1948, y: 912, width: 440, height: 376 })
  // 还原窗口尺寸：回到原矩形（缩放不改写记忆布局）。
  assert.deepEqual(anchorBrowserPanelFloatRect(maximized, { width: 2400, height: 1300 }, viewport), rect)

  // 左/上边（相对 header 下沿）更近：窗口变化时位置不动。
  const leftTop = anchorBrowserPanelFloatRect({ x: 40, y: 100, width: 500, height: 400 }, viewport, { width: 2000, height: 1200 })
  assert.deepEqual(leftTop, { x: 40, y: 100, width: 500, height: 400 })

  // 顶部锚点相对 header 下沿，不是视口 0；窗口变小也保持这段距离。
  const withHeader = { width: 1600, height: 900, insetTop: 36, insetHeaderCard: 52 }
  const topAnchored = anchorBrowserPanelFloatRect({ x: 40, y: 100, width: 500, height: 400 }, withHeader, { ...withHeader, height: 700 })
  assert.equal(topAnchored.y, 100)

  // 尺寸过大时锚定结果原样保留，由调用方钳制（窗口恢复后尺寸不丢）。
  const wide = { x: 100, y: 100, width: 1500, height: 700 }
  const shrunk = anchorBrowserPanelFloatRect(wide, viewport, { width: 800, height: 600 })
  assert.equal(shrunk.width, 1500)
  assert.equal(shrunk.height, 700)
})

test('snapBrowserPanelFloatRect 四条边都贴住对应视口边', () => {
  const top = snapBrowserPanelFloatRect('top', viewport)
  assert.equal(top.y, 12)
  assert.ok(top.width > viewport.width / 2)

  const bottom = snapBrowserPanelFloatRect('bottom', viewport)
  assert.ok(bottom.y + bottom.height >= viewport.height - 13)

  const left = snapBrowserPanelFloatRect('left', viewport)
  assert.equal(left.x, 12)
  assert.ok(left.height > viewport.height / 2)

  const right = snapBrowserPanelFloatRect('right', viewport)
  assert.ok(right.x + right.width >= viewport.width - 13)
})

test('insetTop：悬浮面板上边界停在应用窗口头部下沿，不遮挡 header', () => {
  const withHeader = { width: 1600, height: 900, insetTop: 36 }
  const topBound = 12 + 36

  // 拖动/持久化的 y 越界时回到 header 下沿，且整体仍在视口留白内。
  const clamped = clampBrowserPanelFloatRect({ x: 100, y: 0, width: 500, height: 400 }, withHeader)
  assert.equal(clamped.y, topBound)
  assert.ok(clamped.y + clamped.height <= withHeader.height)

  const tooTall = clampBrowserPanelFloatRect({ x: 100, y: topBound, width: 500, height: 5000 }, withHeader)
  assert.equal(tooTall.height, withHeader.height - topBound - 12)

  // 贴顶 / 贴左右都从 header 下沿起算。
  const top = snapBrowserPanelFloatRect('top', withHeader)
  assert.equal(top.y, topBound)
  const left = snapBrowserPanelFloatRect('left', withHeader)
  assert.equal(left.y, topBound)
  assert.ok(left.y + left.height <= withHeader.height - 12)
  const right = snapBrowserPanelFloatRect('right', withHeader)
  assert.equal(right.y, topBound)
  assert.ok(right.y + right.height <= withHeader.height - 12)

  // 拖顶部边缘向上放大时也钻不到 header 下面。
  const resized = resizeBrowserPanelFloatRect({ x: 100, y: topBound, width: 500, height: 300 }, 'top', 0, -400, withHeader)
  assert.equal(resized.y, topBound)
})

test('insetHeaderCard：悬浮面板让到路由操作卡下面，不遮挡卡片按钮', () => {
  // 真实窗口：标题栏 36 + 卡片区域 52，再加 12 视口留白。
  const withCard = { width: 1600, height: 900, insetTop: 36, insetHeaderCard: 52 }
  const topBound = 12 + 36 + 52
  assert.equal(clampBrowserPanelFloatRect({ x: 100, y: 0, width: 500, height: 400 }, withCard).y, topBound)
  assert.equal(snapBrowserPanelFloatRect('top', withCard).y, topBound)
  assert.equal(snapBrowserPanelFloatRect('left', withCard).y, topBound)
  assert.equal(snapBrowserPanelFloatRect('right', withCard).y, topBound)
  // 没有标题栏读数时不预留卡片区域（无 chrome 宿主）。
  assert.equal(snapBrowserPanelFloatRect('top', { width: 1600, height: 900, insetHeaderCard: 52 }).y, 12)
})

test('resizeBrowserPanelFloatRect 按边伸缩并保持最小尺寸', () => {
  const base = { x: 600, y: 100, width: 600, height: 500 }
  const grownRight = resizeBrowserPanelFloatRect(base, 'right', 120, 0, viewport)
  assert.equal(grownRight.width, 720)
  assert.equal(grownRight.x, 600)

  const shrunkLeft = resizeBrowserPanelFloatRect(base, 'left', 200, 0, viewport)
  assert.equal(shrunkLeft.width, 400)
  assert.equal(shrunkLeft.x, 800)

  const floored = resizeBrowserPanelFloatRect(base, 'right', -5000, 0, viewport)
  assert.equal(floored.width, 340)
})

test('clampBrowserPanelDockWidth 夹在 [320, 900]', () => {
  assert.equal(clampBrowserPanelDockWidth(100), 320)
  assert.equal(clampBrowserPanelDockWidth(500), 500)
  assert.equal(clampBrowserPanelDockWidth(5000), 900)
  assert.equal(clampBrowserPanelDockWidth(Number.NaN), 460)
})

test('normalizeBrowserPanelTabs 丢弃非法条目、去重 id 并限长', () => {
  const tabs = normalizeBrowserPanelTabs([{ id: 'a', url: 'example.com', title: 'Example' }, { id: 'a', url: 'https://dup.example', title: 'dup' }, { id: 'b', url: 'javascript:alert(1)', title: 'bad' }, 'not-a-record', null])
  assert.equal(tabs.length, 2)
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['a', 'b'],
  )
  assert.equal(tabs[0].url, 'https://example.com')
  assert.equal(tabs[1].url, '')

  // 宿主选择过的本地文件页（最近访问 / 重启恢复）要保留 file://。
  const fileTab = normalizeBrowserPanelTabs([{ id: 'f', url: 'file:///C:/Users/me/index.html', title: 'index' }])
  assert.equal(fileTab[0].url, 'file:///C:/Users/me/index.html')

  // Agent 标签的 scope/thread 也要保留，重启后 Agent 往来仍按会话匹配。
  const agentTab = normalizeBrowserPanelTabs([{ id: 'g', url: 'https://example.com', title: '', owner: 'agent', projectId: 'p1', scopeId: 'thread-1', threadId: 'thread-1' }])
  assert.equal(agentTab[0].threadId, 'thread-1')

  const many = Array.from({ length: BROWSER_PANEL_MAX_TABS + 5 }, (_, index) => ({ id: `t${index}`, url: `https://example.com/${index}`, title: '' }))
  assert.equal(normalizeBrowserPanelTabs(many).length, BROWSER_PANEL_MAX_TABS)
})

test('normalizeBrowserPanelGeometry 容错并钳制几何', () => {
  const fallback = normalizeBrowserPanelGeometry(null, viewport)
  assert.equal(fallback.mode, 'docked')
  assert.equal(fallback.dockWidth, 460)

  const restored = normalizeBrowserPanelGeometry({ mode: 'floating', dockWidth: 1200, floatRect: { x: 40, y: 60, width: 500, height: 400 } }, viewport)
  assert.equal(restored.mode, 'floating')
  assert.equal(restored.dockWidth, 900)
  assert.deepEqual(restored.floatRect, { x: 40, y: 60, width: 500, height: 400 })
  // 旧数据没有 floatViewport：按当前视口当作摆放视口。
  assert.deepEqual(restored.floatViewport, viewport)

  const anchored = normalizeBrowserPanelGeometry({ mode: 'floating', floatRect: { x: 2000, y: 900, width: 500, height: 400 }, floatViewport: { width: 2400, height: 1300 } }, viewport)
  // 原始布局原样保留（超出当前视口也照存），窗口恢复后由 anchor 回到原位。
  assert.deepEqual(anchored.floatRect, { x: 2000, y: 900, width: 500, height: 400 })
  assert.deepEqual(anchored.floatViewport, { width: 2400, height: 1300 })

  const corrupt = normalizeBrowserPanelGeometry({ mode: 'weird', dockWidth: 'x', floatRect: 'nope' }, viewport)
  assert.equal(corrupt.mode, 'docked')
  assert.equal(corrupt.dockWidth, 460)
})

test('matchesBrowserPanelAccelerator 严格对齐修饰键并支持禁用', () => {
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'b', ctrlKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'B', metaKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'b' }), false)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'b', ctrlKey: true, shiftKey: true }), false)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+Shift+B', { key: 'b', ctrlKey: true, shiftKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+Alt+B', { key: 'b', ctrlKey: true, altKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+Alt+B', { key: 'b', ctrlKey: true }), false)
  assert.equal(matchesBrowserPanelAccelerator('disabled', { key: 'b', ctrlKey: true }), false)
  assert.equal(matchesBrowserPanelAccelerator(undefined, { key: 'b', ctrlKey: true }), false)
})

test('matchesBrowserFullscreenShortcut 只认 F11 与 macOS 的 ⌃⌘F', () => {
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'F11' }), true)
  // 带修饰键的 F11 不算全屏（Alt+F11 / Ctrl+F11 留给系统或页面）。
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'F11', ctrlKey: true }), false)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'F11', altKey: true }), false)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'f', ctrlKey: true, metaKey: true }), true)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'f', metaKey: true }), false)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'f', ctrlKey: true }), false)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'f', ctrlKey: true, metaKey: true, shiftKey: true }), false)
  // 与面板开合（Ctrl+B / Ctrl+Shift+B）完全不相交。
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'b', ctrlKey: true }), false)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'b', ctrlKey: true, shiftKey: true }), false)
})

test('matchesBrowserImmersiveShortcut 只认 Shift+F11 / ⌃⌘⇧F，且与 F11 不重叠', () => {
  assert.equal(matchesBrowserImmersiveShortcut({ key: 'F11', shiftKey: true }), true)
  assert.equal(matchesBrowserImmersiveShortcut({ key: 'f', ctrlKey: true, metaKey: true, shiftKey: true }), true)
  // 不够 Shift / 多了 Alt / 光按 F11 都不算「只看网页」。
  assert.equal(matchesBrowserImmersiveShortcut({ key: 'F11' }), false)
  assert.equal(matchesBrowserImmersiveShortcut({ key: 'F11', shiftKey: true, altKey: true }), false)
  assert.equal(matchesBrowserImmersiveShortcut({ key: 'F11', shiftKey: true, ctrlKey: true }), false)
  // 两档互斥：同一个按键不会同时命中。
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'F11', shiftKey: true }), false)
  assert.equal(matchesBrowserFullscreenShortcut({ key: 'F11' }), true)
})

test('resolveBrowserPanelFullscreenLevel：无头部依赖窗口全屏', () => {
  assert.equal(resolveBrowserPanelFullscreenLevel(false, false), 'off')
  assert.equal(resolveBrowserPanelFullscreenLevel(false, true), 'off')
  assert.equal(resolveBrowserPanelFullscreenLevel(true, false), 'chrome')
  assert.equal(resolveBrowserPanelFullscreenLevel(true, true), 'immersive')
})

test('stepBrowserPanelGuestDrag：悬浮形态 Ctrl/Cmd+右键拖动按指针位移移动面板', () => {
  const base = { x: 600, y: 120, width: 500, height: 400 }
  const down = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 300, clientY: 200, screenX: 1000, screenY: 500, ctrlKey: true }, base, viewport, 'floating')
  assert.equal(down.handled, true)
  assert.equal(down.rect, null)
  assert.deepEqual(down.drag.rect, base)

  // 指针向右 40 屏素，同时面板自己已经向右挪了 40：访客坐标 (300→260) 是反向的，
  // 但拖动要按屏幕坐标算，所以依旧是 +40。用访客坐标做增量就会在这里反向抖。
  const moved = stepBrowserPanelGuestDrag(down.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 260, clientY: 180, screenX: 1040, screenY: 480, ctrlKey: true }, base, viewport, 'floating')
  assert.equal(moved.handled, true)
  assert.deepEqual(moved.rect, { x: 640, y: 100, width: 500, height: 400 })

  // 松开前最后一段位移也要补上，然后本轮收尾（等 contextmenu）。
  const released = stepBrowserPanelGuestDrag(moved.drag, { eventType: 'mouseup', button: 2, buttons: 0, clientX: 250, clientY: 170, screenX: 1050, screenY: 470, ctrlKey: true }, base, viewport, 'floating')
  assert.equal(released.handled, true)
  assert.deepEqual(released.rect, { x: 650, y: 90, width: 500, height: 400 })
  assert.equal(released.drag.ended, true)

  // mouseup 之后浏览器还会补一条 contextmenu：这一轮的也要吞掉，否则会漏成全局右键卡片。
  const context = stepBrowserPanelGuestDrag(released.drag, { eventType: 'contextmenu', button: 2, buttons: 0, clientX: 250, clientY: 170, screenX: 1050, screenY: 470 }, base, viewport, 'floating')
  assert.equal(context.handled, true)
  assert.equal(context.drag, null)

  // 下一轮不带 Ctrl 的右键照旧交回应用级手势。
  const nextPlain = stepBrowserPanelGuestDrag(context.drag, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 300, clientY: 200 }, base, viewport, 'floating')
  assert.equal(nextPlain.handled, false)
})

test('stepBrowserPanelGuestDrag：没有屏幕坐标时回落访客坐标，仍然可用', () => {
  const base = { x: 600, y: 120, width: 500, height: 400 }
  const down = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 300, clientY: 200, ctrlKey: true }, base, viewport, 'floating')
  const moved = stepBrowserPanelGuestDrag(down.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 330, clientY: 190, ctrlKey: true }, base, viewport, 'floating')
  assert.deepEqual(moved.rect, { x: 630, y: 110, width: 500, height: 400 })
})

test('stepBrowserPanelGuestDrag：拖出视口时钳制，且累加基准跟着钳制结果走', () => {
  const base = { x: 1200, y: 300, width: 380, height: 400 }
  const down = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 10, clientY: 10, screenX: 100, screenY: 100, metaKey: true }, base, viewport, 'floating')
  const moved = stepBrowserPanelGuestDrag(down.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 10, clientY: 10, screenX: 990, screenY: 100, metaKey: true }, base, viewport, 'floating')
  assert.equal(moved.rect.x + moved.rect.width, viewport.width - 12)
  assert.deepEqual(moved.drag.rect, moved.rect)

  const back = stepBrowserPanelGuestDrag(moved.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 10, clientY: 10, screenX: 890, screenY: 100, metaKey: true }, base, viewport, 'floating')
  assert.equal(back.rect.x, moved.rect.x - 100)
})

test('stepBrowserPanelGuestDrag：普通右键交回应用级手势，停靠形态的 Ctrl+右键只吞不拖', () => {
  const base = { x: 600, y: 120, width: 500, height: 400 }
  // 停靠：位置由槽位决定，不移动面板；但 Ctrl+右键仍归面板，不能漏给全局右键卡片。
  const docked = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 300, clientY: 200, screenX: 1000, screenY: 500, ctrlKey: true }, base, viewport, 'docked')
  assert.equal(docked.handled, true)
  assert.equal(docked.drag.ended, false)
  const dockedMove = stepBrowserPanelGuestDrag(docked.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 260, clientY: 180, screenX: 1040, screenY: 480, ctrlKey: true }, base, viewport, 'docked')
  assert.equal(dockedMove.handled, true)
  assert.equal(dockedMove.rect, null)
  const dockedUp = stepBrowserPanelGuestDrag(dockedMove.drag, { eventType: 'mouseup', button: 2, buttons: 0, clientX: 250, clientY: 170, screenX: 1050, screenY: 470, ctrlKey: true }, base, viewport, 'docked')
  assert.equal(dockedUp.handled, true)
  assert.equal(dockedUp.rect, null)
  assert.equal(dockedUp.drag.ended, true)
  const dockedContext = stepBrowserPanelGuestDrag(dockedUp.drag, { eventType: 'contextmenu', button: 2, buttons: 0, clientX: 250, clientY: 170, screenX: 1050, screenY: 470 }, base, viewport, 'docked')
  assert.equal(dockedContext.handled, true)

  // 悬浮但不按 Ctrl：右键序列照旧回传宿主（后退/前进、抽屉、终端集合都靠它）。
  const plainRight = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 300, clientY: 200 }, base, viewport, 'floating')
  assert.equal(plainRight.handled, false)
  assert.equal(plainRight.drag, null)
  assert.equal(plainRight.rect, null)

  const plainMove = stepBrowserPanelGuestDrag(null, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 360, clientY: 240 }, base, viewport, 'floating')
  assert.equal(plainMove.handled, false)
  assert.equal(plainMove.rect, null)

  const plainUp = stepBrowserPanelGuestDrag(null, { eventType: 'mouseup', button: 2, buttons: 0, clientX: 360, clientY: 240 }, base, viewport, 'floating')
  assert.equal(plainUp.handled, false)

  // 普通右键的上下文菜单也不归面板。
  const plainContext = stepBrowserPanelGuestDrag(null, { eventType: 'contextmenu', button: 2, buttons: 0, clientX: 360, clientY: 240 }, base, viewport, 'floating')
  assert.equal(plainContext.handled, false)
})

test('stepBrowserPanelGuestDrag：起拖阀值与 Ctrl 边界', () => {
  const base = { x: 600, y: 120, width: 500, height: 400 }
  // 左键不属于面板手势：交回应用级链路（外部点击关闭、页内点击）。
  const leftDown = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 0, buttons: 1, clientX: 10, clientY: 10 }, base, viewport, 'floating')
  assert.equal(leftDown.handled, false)
  assert.equal(stepBrowserPanelGuestDrag(null, 'bad-message', base, viewport, 'floating').handled, false)

  const down = stepBrowserPanelGuestDrag(null, { eventType: 'mousedown', button: 2, buttons: 2, clientX: 300, clientY: 200, screenX: 1000, screenY: 500, ctrlKey: true }, base, viewport, 'floating')
  assert.equal(down.handled, true)
  assert.equal(down.drag.active, false)

  // 阀值内手抖：不动面板，也不把“按下点”往前挪。
  const jitter = stepBrowserPanelGuestDrag(down.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 298, clientY: 199, screenX: 1002, screenY: 499, ctrlKey: true }, base, viewport, 'floating')
  assert.equal(jitter.handled, true)
  assert.equal(jitter.rect, null)
  assert.equal(jitter.drag.lastX, 1000)

  // 提前松开 Ctrl：结束拖动，本轮右键序列已归面板，紧跟的 contextmenu 也要吞。
  const withoutCtrl = stepBrowserPanelGuestDrag(down.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 340, clientY: 200, screenX: 1040, screenY: 500 }, base, viewport, 'floating')
  assert.equal(withoutCtrl.handled, true)
  assert.equal(withoutCtrl.drag.ended, true)
  assert.equal(withoutCtrl.rect, null)

  // 收尾后的残留状态不会再吞消息（否则下一轮普通右键会被误吃）。
  const afterEnd = stepBrowserPanelGuestDrag(withoutCtrl.drag, { eventType: 'mousemove', button: 0, buttons: 2, clientX: 340, clientY: 200 }, base, viewport, 'floating')
  assert.equal(afterEnd.handled, false)
  assert.equal(afterEnd.drag, null)

  // 右键中途被松开（mouseup 丢在面板外的兜底）：mousemove 的 buttons 已经没有右键位。
  const releasedElsewhere = stepBrowserPanelGuestDrag(down.drag, { eventType: 'mousemove', button: 0, buttons: 0, clientX: 340, clientY: 200, screenX: 1040, screenY: 500, ctrlKey: true }, base, viewport, 'floating')
  assert.equal(releasedElsewhere.drag, null)
  assert.equal(releasedElsewhere.rect, null)
})

test('resolveBrowserPanelFocusTabId：只跟随聚焦会话的操作标签', () => {
  const tabs = [
    { id: 't1', url: '', title: '', owner: 'agent', projectId: 'p1', scopeId: 'thread-a', threadId: 'thread-a' },
    { id: 't2', url: '', title: '', owner: 'agent', projectId: 'p1', scopeId: 'thread-a', threadId: 'thread-a' },
    { id: 't3', url: '', title: '', owner: 'agent', projectId: 'p1', scopeId: 'thread-b', threadId: 'thread-b' },
    { id: 'u1', url: '', title: '', owner: 'user' },
  ]

  // 未开启聚焦：不跟随。
  assert.equal(resolveBrowserPanelFocusTabId(null, tabs, 't1', { tabId: 't2', threadId: 'thread-a' }), null)
  // 聚焦会话的其他标签被操作：切过去。
  assert.equal(resolveBrowserPanelFocusTabId('thread-a', tabs, 't1', { tabId: 't2', threadId: 'thread-a' }), 't2')
  // 已在看同一个标签：不重复切换。
  assert.equal(resolveBrowserPanelFocusTabId('thread-a', tabs, 't2', { tabId: 't2', threadId: 'thread-a' }), null)
  // 别的会话 / 用户标签被操作：不跟。
  assert.equal(resolveBrowserPanelFocusTabId('thread-a', tabs, 't1', { tabId: 't3', threadId: 'thread-b' }), null)
  assert.equal(resolveBrowserPanelFocusTabId('thread-a', tabs, 't1', { tabId: 'u1' }), null)
  // 标签还没回填到 store（只有 id）：不切，等 tab-added。
  assert.equal(resolveBrowserPanelFocusTabId('thread-a', tabs, 't1', { tabId: 'missing', threadId: 'thread-a' }), null)
  // 活动事件没带 threadId 时，以 store 里的归属为准。
  assert.equal(resolveBrowserPanelFocusTabId('thread-a', tabs, 't1', { tabId: 't2' }), 't2')
})

// 保守版跟随：面板开着 + 设置开启才跟随（含用户标签），面板关着绝不切；聚焦会话模式优先。
test('shouldFollowBrowserPanelActivity：面板开着才跟随，且支持用户标签', () => {
  const tabs = [
    { id: 'a1', url: 'https://a.test/', title: 'A', owner: 'agent', projectId: 'p1', scopeId: 's1', threadId: 'thread-a' },
    { id: 'u1', url: 'https://u.test/', title: 'U', owner: 'user' },
  ]
  const base = { autoFocusPanel: true, focusThreadId: null, tabs, activeTabId: 'a1' }

  // 面板关着：不跟随（也不主动展开）。
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: false, activity: { tabId: 'u1' } }), null)
  // 面板开着 + 默认开启：跟随用户标签。
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: true, activity: { tabId: 'u1' } }), 'u1')
  // 设置关掉：不跟随。
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: true, autoFocusPanel: false, activity: { tabId: 'u1' } }), null)
  // 已经在看这个标签：不重复切。
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: true, activity: { tabId: 'a1' } }), null)
  // 标签不在面板里：不跟随。
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: true, activity: { tabId: 'ghost' } }), null)
  // 显式聚焦会话优先：只跟随该会话的标签，不受 autoFocusPanel 开关影响。
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: false, focusThreadId: 'thread-a', activity: { tabId: 'a1' } }), null)
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: true, focusThreadId: 'thread-a', activity: { tabId: 'u1' } }), null)
  assert.equal(shouldFollowBrowserPanelActivity({ ...base, panelVisible: true, activeTabId: 'u1', focusThreadId: 'thread-a', activity: { tabId: 'a1' } }), 'a1')
})

// 标注浮层收尾：同窗口里被压制的第二份面板不能替别人关掉刚打开的标注（点了就闪没）。
test('shouldCloseBrowserAnnotation：只由亲手打开的宿主收尾', () => {
  const base = { owned: true, annotatingTabId: 't1', visible: true, activeTabId: 't1' }

  // 本宿主开着、标签也没切：继续标注。
  assert.equal(shouldCloseBrowserAnnotation(base), false)
  // 面板收起 / rail 切走：退出。
  assert.equal(shouldCloseBrowserAnnotation({ ...base, visible: false }), true)
  // 切到别的标签：退出。
  assert.equal(shouldCloseBrowserAnnotation({ ...base, activeTabId: 't2' }), true)
  // 没有标注在开：不用收。
  assert.equal(shouldCloseBrowserAnnotation({ ...base, annotatingTabId: null }), false)
  // 关键回归：标注是另一份宿主开的（本份不可见），本份一律不动它。
  assert.equal(shouldCloseBrowserAnnotation({ ...base, owned: false, visible: false }), false)
  assert.equal(shouldCloseBrowserAnnotation({ ...base, owned: false, visible: true, activeTabId: 't2' }), false)
})

const mkTab = (id, projectId) => ({ id, url: '', title: '', owner: projectId ? 'agent' : 'user', ...(projectId ? { projectId } : {}) })

test('pickActiveAfterTabClose：关闭标签后显示相邻的上一个，而不是分组第一个', () => {
  const tabs = [mkTab('a'), mkTab('b'), mkTab('c'), mkTab('d')]
  assert.equal(pickActiveAfterTabClose(tabs, 'user', 'c'), 'b')
  assert.equal(pickActiveAfterTabClose(tabs, 'user', 'd'), 'c')
  assert.equal(pickActiveAfterTabClose(tabs, 'user', 'a'), 'b')
  assert.equal(pickActiveAfterTabClose([mkTab('a')], 'user', 'a'), null)
})

test('pickActiveAfterTabClose：只在目标分组内取标签', () => {
  const tabs = [mkTab('p1', 'proj'), mkTab('u1'), mkTab('p2', 'proj'), mkTab('u2')]
  assert.equal(pickActiveAfterTabClose(tabs, 'proj', 'p2'), 'p1')
  assert.equal(pickActiveAfterTabClose(tabs, 'proj', 'p1'), 'p2')
  assert.equal(pickActiveAfterTabClose(tabs, 'user', 'p2'), 'u1')
})

test('reorderBrowserPanelTabs：拖到目标标签前/后并保留其它标签', () => {
  const tabs = ['a', 'b', 'c', 'd'].map((id) => mkTab(id))
  const ids = (list) => list.map((tab) => tab.id)
  assert.deepEqual(ids(reorderBrowserPanelTabs(tabs, 'd', 'b', 'before')), ['a', 'd', 'b', 'c'])
  assert.deepEqual(ids(reorderBrowserPanelTabs(tabs, 'a', 'c', 'after')), ['b', 'c', 'a', 'd'])
  assert.deepEqual(ids(reorderBrowserPanelTabs(tabs, 'b', 'd', 'after')), ['a', 'c', 'd', 'b'])
  assert.deepEqual(ids(reorderBrowserPanelTabs(tabs, 'a', 'a', 'after')), ['a', 'b', 'c', 'd'])
  assert.deepEqual(ids(reorderBrowserPanelTabs(tabs, 'missing', 'b', 'before')), ['a', 'b', 'c', 'd'])
})
