const STORAGE_KEY = 'workbench-site-theme'
const MODES = ['system', 'light', 'dark']
const LABELS = { system: '跟随系统', light: '浅色', dark: '深色' }

const root = document.documentElement
const media = window.matchMedia('(prefers-color-scheme: dark)')
const themeToggle = document.querySelector('[data-theme-toggle]')
const themeLabel = document.querySelector('[data-theme-label]')
const navToggle = document.querySelector('.nav-toggle')
const nav = document.querySelector('.site-nav')
const navLinks = [...document.querySelectorAll('.site-nav__link')]

function readMode() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return MODES.includes(stored) ? stored : 'system'
  } catch {
    return 'system'
  }
}

function writeMode(mode) {
  try {
    localStorage.setItem(STORAGE_KEY, mode)
  } catch {
    // 隐私模式或 file:// 下存储不可用时，主题只在本次会话内生效。
  }
}

function applyTheme(mode) {
  const theme = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode
  root.dataset.themeMode = mode
  root.dataset.theme = theme
  root.style.colorScheme = theme
  if (themeLabel) {
    themeLabel.textContent = LABELS[mode]
  }
  if (themeToggle) {
    themeToggle.setAttribute('aria-label', `切换主题（当前：${LABELS[mode]}）`)
  }
}

function setNavOpen(open) {
  if (!nav || !navToggle) {
    return
  }
  nav.classList.toggle('is-open', open)
  navToggle.setAttribute('aria-expanded', String(open))
}

applyTheme(readMode())

themeToggle?.addEventListener('click', () => {
  const next = MODES[(MODES.indexOf(readMode()) + 1) % MODES.length]
  writeMode(next)
  applyTheme(next)
})

media.addEventListener('change', () => {
  if (readMode() === 'system') {
    applyTheme('system')
  }
})

navToggle?.addEventListener('click', () => {
  setNavOpen(!nav.classList.contains('is-open'))
})

for (const link of navLinks) {
  link.addEventListener('click', () => setNavOpen(false))
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    setNavOpen(false)
  }
})

const sections = navLinks.map((link) => document.querySelector(link.getAttribute('href'))).filter(Boolean)

if (sections.length > 0) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          continue
        }
        for (const link of navLinks) {
          const isCurrent = link.getAttribute('href') === `#${entry.target.id}`
          if (isCurrent) {
            link.setAttribute('aria-current', 'true')
          } else {
            link.removeAttribute('aria-current')
          }
        }
      }
    },
    { rootMargin: '-40% 0px -55% 0px' },
  )
  for (const section of sections) {
    observer.observe(section)
  }
}
