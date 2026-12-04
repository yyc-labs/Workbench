import { memo, useMemo } from 'react'
import { type FileIconGlyph, resolveFileIcon } from '../lib/fileIcon'

/** 文档底：圆角纸面 + 右上折角，与方案 C 同款的细描边、圆线帽。 */
const DOC_BODY = 'M8.8 2.2 11.8 5.2v7.6a1.4 1.4 0 0 1-1.4 1.4H4.2a1.4 1.4 0 0 1-1.4-1.4V3.6a1.4 1.4 0 0 1 1.4-1.4Z'
const DOC_FOLD = 'M8.8 2.2v3h3'

const GLYPHS: Record<Exclude<FileIconGlyph, 'letter'>, JSX.Element> = {
  braces: (
    <>
      <path d="M6.5 8c-.8 0-.9.6-.9 1.2 0 .7-.2 1-.9 1 .7 0 .9.3.9 1 0 .6.1 1.2.9 1.2" />
      <path d="M8.3 8c.8 0 .9.6.9 1.2 0 .7.2 1 .9 1-.7 0-.9.3-.9 1 0 .6-.1 1.2-.9 1.2" />
    </>
  ),
  hash: (
    <>
      <path d="M6.6 8.2v4M8.6 8.2v4M5.4 9.5h4.4M5.4 11h4.4" />
    </>
  ),
  lines: (
    <>
      <path d="M5.2 8.8h4.6M5.2 10.6h3.2" />
    </>
  ),
  image: (
    <>
      <circle cx="6.1" cy="8.7" r=".9" />
      <path d="M4.9 12l1.7-1.9 1.3 1.3 1.6-1.9 1.9 2.5" />
    </>
  ),
  play: <path d="M6.6 8.2v4l3.6-2Z" />,
  wave: <path d="M5 9.2v2M6.6 8.4v3.6M8.2 9.8v1.4M9.8 8.8v2.6" />,
  archive: (
    <>
      <path d="M5 8.6h4.8v3.6H5Z" />
      <path d="M7.4 8.6v1.2M6.8 9.8h1.2" />
    </>
  ),
  terminal: (
    <>
      <path d="M5.2 8.6 6.6 10 5.2 11.4" />
      <path d="M7.6 11.4h2.6" />
    </>
  ),
  sliders: (
    <>
      <path d="M5 9.2h4.8M5 11.4h4.8" />
      <circle cx="8.4" cy="9.2" r=".9" />
      <circle cx="6.2" cy="11.4" r=".9" />
    </>
  ),
  key: (
    <>
      <circle cx="6.3" cy="9.1" r="1.5" />
      <path d="M7.4 10.2 10.2 13M9.2 11.6l.9-.9M10.2 12.6l.8-.8" />
    </>
  ),
  lock: (
    <>
      <rect x="5.6" y="9.8" width="4" height="3" rx=".8" />
      <path d="M6.4 9.8V9a1.2 1.2 0 0 1 2.4 0v.8" />
    </>
  ),
  table: (
    <>
      <rect x="4.8" y="8.4" width="5.4" height="4" rx=".8" />
      <path d="M4.8 10.4h5.4M7.6 8.4v4" />
    </>
  ),
  database: (
    <>
      <ellipse cx="7.6" cy="8.8" rx="2.8" ry="1.1" />
      <path d="M4.8 8.8v2.8c0 .6 1.3 1.1 2.8 1.1s2.8-.5 2.8-1.1V8.8" />
    </>
  ),
  branch: (
    <>
      <circle cx="6" cy="8.4" r=".9" />
      <circle cx="6" cy="11.8" r=".9" />
      <circle cx="9.6" cy="8.4" r=".9" />
      <path d="M6 9.3v1.6M9.6 9.3v.4c0 1.3-1.1 1.9-2.4 2.1" />
    </>
  ),
  font: (
    <>
      <path d="M5.4 12.2 7.6 7.8l2.2 4.4M6.2 10.6h2.8" />
    </>
  ),
  chip: (
    <>
      <rect x="5.4" y="8.6" width="4.4" height="3.6" rx=".8" />
      <path d="M6.8 8.6V7.6M8.4 8.6V7.6M6.8 12.2v1M8.4 12.2v1M5.4 9.6H4.4M5.4 11.2H4.4M9.8 9.6h1M9.8 11.2h1" />
    </>
  ),
  container: (
    <>
      <rect x="4.8" y="9" width="5.4" height="3.4" rx=".6" />
      <path d="M6.6 9v3.4M8.4 9v3.4M4.8 10.7h5.4" />
    </>
  ),
  pie: (
    <>
      <circle cx="7.6" cy="10.2" r="2.4" />
      <path d="M7.6 7.8v2.4l2.1 1.1" />
    </>
  ),
  bezier: (
    <>
      <path d="M5 12c.4-3.6 2-5 4.8-4.4" />
      <circle cx="5" cy="12" r=".8" />
      <circle cx="9.8" cy="7.6" r=".8" />
    </>
  ),
  hexagon: <path d="M7.6 7.6l2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z" />,
  chevrons: (
    <>
      <path d="M6.3 8.3 4.9 9.7l1.4 1.4" />
      <path d="M8.5 8.3l1.4 1.4-1.4 1.4" />
    </>
  ),
}

type FileIconProps = {
  /** 文件名或相对/绝对路径，按扩展名与特殊文件名解析图标。 */
  path: string
  className?: string
}

export const FileIcon = memo(function FileIcon({ path, className = '' }: FileIconProps) {
  const spec = useMemo(() => resolveFileIcon(path), [path])
  if (spec.glyph === 'letter') {
    const label = spec.label ?? ''
    const fontSize = label.length >= 3 ? 7 : label.length === 2 ? 10 : 12
    return (
      <svg viewBox="0 0 16 16" className={`shrink-0 ${className}`} aria-hidden="true">
        <text x="8" y="8" textAnchor="middle" dominantBaseline="central" fontSize={fontSize} fontWeight="700" fill={spec.color} fontFamily='-apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif'>
          {label}
        </text>
      </svg>
    )
  }
  if (spec.glyph === 'lines') {
    return (
      <svg viewBox="0 0 16 16" className={`shrink-0 ${className}`} aria-hidden="true" fill="none" stroke={spec.color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
        <path d={DOC_BODY} strokeOpacity="0.5" />
        <path d={DOC_FOLD} strokeOpacity="0.5" />
        <path d="M5.2 8.8h4.6M5.2 10.6h3.2" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 16 16" className={`shrink-0 ${className}`} aria-hidden="true" fill="none" stroke={spec.color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <g transform="translate(8 8) scale(1.8) translate(-7.6 -10)" strokeWidth="0.72">
        {GLYPHS[spec.glyph]}
      </g>
    </svg>
  )
})
