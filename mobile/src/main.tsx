import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from './App'
import { installRuntimePolyfills } from './lib/polyfills'
import { supportsCascadeLayers } from './lib/webviewSupport'
import './styles/app.css'

// 必须先于任何组件模块的首次渲染：老 WebView 缺 Object.hasOwn 时 Markdown 解析链会直接白屏。
installRuntimePolyfills()

// Chrome 83（部分 Android WebView）不支持 flex gap，布局会退化成元素紧贴。
function supportsFlexGap(): boolean {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;display:flex;gap:2px;visibility:hidden'
  const first = document.createElement('i')
  const second = document.createElement('i')
  first.style.cssText = 'display:block;width:10px;height:10px;flex:none'
  second.style.cssText = first.style.cssText
  probe.append(first, second)
  document.body.append(probe)
  const supported = second.getBoundingClientRect().left - first.getBoundingClientRect().right >= 2
  probe.remove()
  return supported
}

// Chrome 99 以下（部分 Android WebView）不支持 CSS 级联层，@layer base 里的按钮重置会被整块丢弃。
// 降级：注入元素级重置（特异性 0,0,1），组件类规则照常覆盖它，不需要为老版本另写一份组件样式。
const LEGACY_BASE_RESET = `
button { font: inherit; color: inherit; border: 0; background: none; cursor: pointer; outline: none; }
button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
input, textarea { font: inherit; color: inherit; }
svg { display: block; }
`

function applyLegacyBaseReset(): void {
  const style = document.createElement('style')
  style.textContent = LEGACY_BASE_RESET
  document.head.append(style)
}

const root = document.documentElement
if (!supportsFlexGap()) root.classList.add('no-flex-gap')
if (!supportsCascadeLayers()) applyLegacyBaseReset()

const container = document.getElementById('root')
if (!container) throw new Error('Root element is missing.')

createRoot(container).render(
  <StrictMode>
    <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
    </HashRouter>
  </StrictMode>,
)
