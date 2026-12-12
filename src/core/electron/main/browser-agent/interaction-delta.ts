import type { InteractionSignature } from './snapshot-types'

/**
 * 把「点击前 / 点击后」的交互签名压成一句差异描述。
 *
 * 目的：一次 click 只回 `clicked` 时，模型无法判断它是「打开了下拉」「提交了表单」还是
 * 「什么都没发生」，只能靠截图或再写一次 evaluate 去确认——这两步都很贵。
 */
export function describeInteractionDelta(before: InteractionSignature | null, after: InteractionSignature | null): string {
  if (!before || !after) return ''
  const parts: string[] = []
  const optionDelta = after.optionCount - before.optionCount
  if (optionDelta > 0) {
    // 采样只取开头几个；数量多于样本时必须带省略号，否则「+5 option(s): a / b / c」看上去像只有三个。
    const sample = after.optionSample.slice(0, 3).filter(Boolean)
    const more = after.optionCount > sample.length ? ' …' : ''
    parts.push(`+${optionDelta} option(s)${sample.length > 0 ? `: ${sample.join(' / ')}${more}` : ''}`)
  } else if (optionDelta < 0) {
    // 收敛成一句自然语言：`-2 option(s)` 读起来像负数指标，`options closed: 2` 才是在描述「收起了 2 个选项」。
    parts.push(`options closed: ${-optionDelta}`)
  }
  const expandedBefore = new Map(before.expanded.map((entry) => [entry.split(':')[0], entry.split(':').slice(1).join(':')]))
  const changes: string[] = []
  for (const entry of after.expanded) {
    const [name, value] = [entry.split(':')[0], entry.split(':').slice(1).join(':')]
    const previous = expandedBefore.get(name)
    if (previous !== value) changes.push(`${name || 'element'}: ${previous ?? '∅'} → ${value}`)
  }
  for (const [name, value] of expandedBefore) {
    if (!after.expanded.some((entry) => entry.split(':')[0] === name)) changes.push(`${name || 'element'}: ${value} → ∅`)
  }
  if (changes.length > 0) parts.push(changes.slice(0, 3).join(', '))
  const dialogDelta = after.dialogCount - before.dialogCount
  if (dialogDelta > 0) parts.push(`+${dialogDelta} dialog(s)`)
  else if (dialogDelta < 0) parts.push(`${dialogDelta} dialog(s)`)
  if (before.focus !== after.focus && after.focus && after.focus !== before.focus) parts.push(`focus: ${after.focus}`)
  if (parts.length === 0 && before.domNodes !== after.domNodes) {
    const delta = after.domNodes - before.domNodes
    parts.push(`dom ${delta > 0 ? '+' : ''}${delta} node(s)`)
  }
  if (parts.length === 0) return 'no visible change'
  return parts.join(' · ')
}
