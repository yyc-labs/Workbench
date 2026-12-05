import { memo, useMemo } from 'react'
import { FILE_DOC_BODY_PATH, FILE_DOC_FOLD_PATH, FILE_ICON_SHAPE_TRANSFORM, FILE_ICON_SHAPES, FILE_TEXT_LINES_PATH, type FileIconPrimitive } from '../../shared/fileTypeIconShapes'
import { resolveFileIcon } from '../lib/fileIcon'

function FileIconPrimitives({ primitives }: { primitives: FileIconPrimitive[] }) {
  return primitives.map((primitive, index) => {
    if (primitive.t === 'path') return <path key={index} d={primitive.d} />
    if (primitive.t === 'circle') return <circle key={index} cx={primitive.cx} cy={primitive.cy} r={primitive.r} />
    if (primitive.t === 'rect') return <rect key={index} x={primitive.x} y={primitive.y} width={primitive.w} height={primitive.h} rx={primitive.rx} />
    return <ellipse key={index} cx={primitive.cx} cy={primitive.cy} rx={primitive.rx} ry={primitive.ry} />
  })
}

const { center, scale, strokeWidth } = FILE_ICON_SHAPE_TRANSFORM
const SHAPE_TRANSFORM = `translate(8 8) scale(${scale}) translate(-${center[0]} -${center[1]})`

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
        <path d={FILE_DOC_BODY_PATH} strokeOpacity="0.5" />
        <path d={FILE_DOC_FOLD_PATH} strokeOpacity="0.5" />
        <path d={FILE_TEXT_LINES_PATH} />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 16 16" className={`shrink-0 ${className}`} aria-hidden="true" fill="none" stroke={spec.color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <g transform={SHAPE_TRANSFORM} strokeWidth={strokeWidth}>
        <FileIconPrimitives primitives={FILE_ICON_SHAPES[spec.glyph]} />
      </g>
    </svg>
  )
})
