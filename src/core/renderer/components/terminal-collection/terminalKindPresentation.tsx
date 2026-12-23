import { Bot, Eye, ListTree, Server, SquareTerminal, TerminalSquare } from 'lucide-react'
import type { TerminalProcessKind } from '../../../shared/terminals'

/** 终端类型图标与状态点配色（终端集合面板与代码页终端面板共用）。 */
export function TerminalKindIcon({ kind, className = 'h-3 w-3 shrink-0' }: { kind: TerminalProcessKind; className?: string }) {
  switch (kind) {
    case 'primary':
      return <Server className={className} />
    case 'run':
      return <ListTree className={className} />
    case 'agent':
      return <Bot className={className} />
    case 'script':
      return <SquareTerminal className={className} />
    case 'float':
      return <TerminalSquare className={className} />
    case 'toolbox':
      return <Eye className={className} />
  }
}

export function terminalStatusDotClass(status: string): string {
  if (status === 'running' || status === 'ready') return 'bg-[color:var(--color-success)]'
  if (status === 'stopping' || status === 'starting') return 'bg-[color:var(--color-warning)]'
  if (status === 'failed' || status === 'error') return 'bg-[color:var(--color-destructive)]'
  return 'bg-[color:var(--color-muted-foreground)]'
}
