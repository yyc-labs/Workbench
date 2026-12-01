import { HelpCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { Tooltip } from '../../components/ui/tooltip'

export function SettingsHelpTip({ content, label }: { content: ReactNode; label?: string }) {
  if (!content) return null
  return (
    <Tooltip content={<div className="leading-5">{content}</div>} maxWidth={400}>
      <span tabIndex={0} aria-label={label} className="quiet-control inline-flex h-5 w-5 shrink-0 cursor-help items-center justify-center rounded-full align-middle text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)] focus-visible:text-[color:var(--color-foreground)]">
        <HelpCircle className="h-3.5 w-3.5" strokeWidth={1.8} />
      </span>
    </Tooltip>
  )
}
