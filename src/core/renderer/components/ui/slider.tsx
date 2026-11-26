import * as React from 'react'
import { cn } from '@/lib/utils'

type SliderProps = Omit<React.ComponentProps<'input'>, 'type' | 'onChange' | 'value'> & {
  value: number
  min: number
  max: number
  step?: number
  onValueChange: (value: number) => void
  /** 拖动中每帧回调 onValueChange；松手、失焦、键盘落定后再回调一次，供调用方持久化。 */
  onValueCommit?: (value: number) => void
}

/**
 * 统一滑杆：range 只提供值语义，外观由 app-slider 样式用 token 接管，深浅色共用同一套变量。
 */
const Slider = React.forwardRef<HTMLInputElement, SliderProps>(({ className, value, min, max, step = 1, onValueChange, onValueCommit, ...props }, ref) => {
  const clamped = Math.min(max, Math.max(min, value))
  const progress = max > min ? ((clamped - min) / (max - min)) * 100 : 0
  const commit = (event: React.SyntheticEvent<HTMLInputElement>) => {
    onValueCommit?.(Number(event.currentTarget.value))
  }

  return (
    <input
      ref={ref}
      type="range"
      className={cn('app-slider', className)}
      style={{ '--app-slider-progress': `${progress}%` } as React.CSSProperties}
      min={min}
      max={max}
      step={step}
      value={clamped}
      onChange={(event) => onValueChange(Number(event.currentTarget.value))}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
      {...props}
    />
  )
})
Slider.displayName = 'Slider'

export { Slider }
