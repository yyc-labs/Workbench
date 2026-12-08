import { randomUUID } from 'node:crypto'
import type { BrowserContentStyle } from '../../../../shared/browserAgent/types'
import { MAX_CONTENT_STYLE_BYTES, MAX_CONTENT_STYLE_ORIGINS, MAX_CONTENT_STYLES_PER_ORIGIN, MAX_CONTENT_STYLES_TOTAL_BYTES, normalizeContentStyleOrigin } from '../../../../shared/browserAgent/types'

export class StyleStoreError extends Error {
  constructor(
    public readonly code: 'STYLE_TOO_LARGE' | 'STYLE_LIMIT_REACHED' | 'STYLE_NOT_FOUND',
    message: string,
  ) {
    super(message)
  }
}

export function newContentStyleId(): string {
  return `style-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
}

export function stylesForOrigin(styles: readonly BrowserContentStyle[], origin: string): BrowserContentStyle[] {
  return styles.filter((style) => style.origin === origin)
}

export function assertStyleBudget(styles: readonly BrowserContentStyle[], origin: string, css: string): void {
  const normalizedOrigin = normalizeContentStyleOrigin(origin)
  if (!normalizedOrigin) throw new StyleStoreError('STYLE_LIMIT_REACHED', 'Origin-scoped styles need an http(s) origin.')
  const bytes = Buffer.byteLength(css, 'utf8')
  if (bytes > MAX_CONTENT_STYLE_BYTES) throw new StyleStoreError('STYLE_TOO_LARGE', `A style is limited to ${MAX_CONTENT_STYLE_BYTES} bytes.`)
  const sameOrigin = stylesForOrigin(styles, normalizedOrigin)
  if (sameOrigin.length >= MAX_CONTENT_STYLES_PER_ORIGIN) throw new StyleStoreError('STYLE_LIMIT_REACHED', `At most ${MAX_CONTENT_STYLES_PER_ORIGIN} styles per origin.`)
  const origins = new Set(styles.map((style) => style.origin))
  if (!origins.has(normalizedOrigin) && origins.size >= MAX_CONTENT_STYLE_ORIGINS) throw new StyleStoreError('STYLE_LIMIT_REACHED', `At most ${MAX_CONTENT_STYLE_ORIGINS} origins can have persistent styles.`)
  const total = styles.reduce((sum, style) => sum + Buffer.byteLength(style.css, 'utf8'), 0) + bytes
  if (total > MAX_CONTENT_STYLES_TOTAL_BYTES) throw new StyleStoreError('STYLE_LIMIT_REACHED', `Total persistent style budget (${MAX_CONTENT_STYLES_TOTAL_BYTES} bytes) is full.`)
}
