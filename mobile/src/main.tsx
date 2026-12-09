import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from './App'
import './styles/app.css'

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

if (!supportsFlexGap()) document.documentElement.classList.add('no-flex-gap')

const container = document.getElementById('root')
if (!container) throw new Error('Root element is missing.')

createRoot(container).render(
  <StrictMode>
    <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
    </HashRouter>
  </StrictMode>,
)
