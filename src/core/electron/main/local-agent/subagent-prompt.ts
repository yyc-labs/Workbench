/**
 * 子 Agent 的 user 指令。
 *
 * `runChild` 与提示词调试脚本（script/agent-prompt-dump.mjs）共用这一份，避免文案两边漂移。
 * 子 Agent 的 system / projectContext 与父对话逐字节相同，这里只负责它独有的这段 user 消息。
 */
export function buildLocalAgentSubagentPrompt(goal: string, context?: string): string {
  return [
    'You are a sub-agent launched by another agent inside this desktop workspace. Complete the goal independently and finish with a concise report for the parent agent; only your final message is returned to it, so include the findings, file paths or URLs it needs.',
    'You may ask the user with ask_user when a real decision changes what you do: the question is shown to them as coming from a sub-agent and the answer comes straight back to you. Do not ask for permission to continue — either ask a real decision or finish with the report.',
    'If a nested sub-agent leaves a question in its report, ask the user yourself or carry it into your report instead of deciding for them.',
    '',
    `Goal:\n${goal}`,
    ...(context ? ['', `Context:\n${context}`] : []),
  ].join('\n')
}
