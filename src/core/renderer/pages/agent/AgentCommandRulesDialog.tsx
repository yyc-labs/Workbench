import type { LocalAgentCommandRule, LocalAgentCommandSuggestion } from '../../../shared/localAgent/commandRules'
import { ModalShell } from '../../components/ModalShell'
import { AgentCommandRulesSuggestionCard } from './AgentCommandRulesSuggestionCard'

type AgentCommandRulesDialogProps = {
  open: boolean
  items: LocalAgentCommandSuggestion[]
  onSave: (rules: LocalAgentCommandRule[]) => void | Promise<void>
  onDismiss: () => void
  onClose: () => void
}

/**
 * 会话结束后的免问建议弹窗：入口是左下角那条 toast 的「查看」。
 * 对话流里不再占位；卡片本体仍负责逐条改正则/取消，关掉弹窗不写任何文件。
 */
export function AgentCommandRulesDialog({ open, items, onSave, onDismiss, onClose }: AgentCommandRulesDialogProps) {
  return (
    <ModalShell open={open && items.length > 0} onClose={onClose} widthClassName="max-w-[820px]">
      <AgentCommandRulesSuggestionCard items={items} onSave={onSave} onDismiss={onDismiss} frameless />
    </ModalShell>
  )
}
