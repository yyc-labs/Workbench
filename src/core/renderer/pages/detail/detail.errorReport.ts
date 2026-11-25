import { useI18n } from '../../i18n'
import type { AiCommitLogEntry } from './detail.aiCommitPanel.types'
import { stripAnsi } from './detail.aiFlow'
import { formatLogTime, getOperationLabel, getOperationStatusText } from './detail.gitOperations'

type Translator = ReturnType<typeof useI18n>['t']

export type ErrorReportItem = {
  id: string
  title: string
  time: string
  preview: string
  section: string
}

/** 弹窗里最多列出的报错条数；更早的报错仍留在日志面板中。 */
export const MAX_ERROR_REPORT_ITEMS = 20
const MAX_PREVIEW_CHARS = 160

function firstLine(text: string): string {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean)
  if (!line) return ''
  return line.length > MAX_PREVIEW_CHARS ? `${line.slice(0, MAX_PREVIEW_CHARS)}…` : line
}

function sectionHeader(label: string, time: string): string {
  return time ? `=== ${label} · ${time} ===` : `=== ${label} ===`
}

/** 从当前日志流与预检错误中提取报错条目：预检错误在前，其余按时间从新到旧。 */
export function buildErrorReportItems(t: Translator, gitErrors: string[], entries: AiCommitLogEntry[]): ErrorReportItem[] {
  const items: ErrorReportItem[] = []
  const preflightLabel = t('detail.middlePanelErrorSourcePreflight')

  gitErrors.forEach((message, index) => {
    const clean = stripAnsi(message).trim()
    if (!clean) return
    items.push({
      id: `preflight:${index}`,
      title: preflightLabel,
      time: '',
      preview: firstLine(clean),
      section: `${sectionHeader(preflightLabel, '')}\n${clean}`,
    })
  })

  for (const entry of [...entries].reverse()) {
    if (entry.kind === 'ai-commit') {
      const failedSteps = entry.steps.filter((step) => step.status === 'error')
      if (entry.status !== 'error' && failedSteps.length === 0) continue
      const time = formatLogTime(entry.startedAt)
      const rawText = stripAnsi(entry.rawText).trim()
      const stepLines = failedSteps.map((step) => `- ${step.label}${step.detail ? `: ${stripAnsi(step.detail)}` : ''}`)
      const stepLabels = failedSteps.map((step) => step.label).join(', ')
      const parts = [sectionHeader(`${t('detail.middlePanelLogAiEntry')} · ${t('detail.middlePanelAiStepError')}`, time)]
      if (stepLines.length > 0) parts.push(stepLines.join('\n'))
      if (rawText) parts.push(rawText)
      items.push({
        id: `${entry.id}:ai`,
        title: stepLabels ? `${t('detail.middlePanelLogAiEntry')} · ${stepLabels}` : t('detail.middlePanelLogAiEntry'),
        time,
        preview: firstLine(stepLines[0] ?? rawText),
        section: parts.join('\n'),
      })
      continue
    }

    if (entry.kind === 'git-op') {
      const result = entry.result
      if (result.ok || result.skipped) continue
      const time = formatLogTime(result.checkedAt || entry.startedAt)
      const operationLabel = getOperationLabel(result.operation)
      const output = stripAnsi(result.output).trim()
      const parts = [sectionHeader(`${t('detail.middlePanelLogGitEntry')} · ${operationLabel} · ${getOperationStatusText(result)}`, time)]
      if (result.command) parts.push(`$ ${stripAnsi(result.command)}`)
      if (output) parts.push(output)
      items.push({
        id: `${entry.id}:git`,
        title: `${t('detail.middlePanelLogGitEntry')} · ${operationLabel}`,
        time,
        preview: firstLine(output),
        section: parts.join('\n'),
      })
      continue
    }

    if (entry.status !== 'failed') continue
    const time = formatLogTime(entry.startedAt)
    const nodeLabels = new Map(entry.graph.nodes.map((node) => [node.id, node.data.label || node.data.operation] as const))
    for (const [nodeId, state] of Object.entries(entry.runState.nodeStates)) {
      if (state.status !== 'failed') continue
      const nodeLabel = nodeLabels.get(nodeId) ?? nodeId
      const reason = stripAnsi(state.reason ?? '').trim()
      items.push({
        id: `${entry.id}:workflow:${nodeId}`,
        title: `${t('detail.middlePanelLogWorkflowEntry')} · ${nodeLabel}`,
        time,
        preview: firstLine(reason),
        section: `${sectionHeader(`${t('detail.middlePanelLogWorkflowEntry')} · ${nodeLabel} · ${t('detail.gitWorkflowRunFailed')}`, time)}\n${reason}`,
      })
    }
  }

  return items.slice(0, MAX_ERROR_REPORT_ITEMS)
}

/** 把选中的报错拼成一份可粘贴的纯文本报告，附带日志时间与预检状态。 */
export function buildErrorReportText(t: Translator, items: ErrorReportItem[], stateLabels: string[]): string {
  const sections: string[] = [`[${t('detail.middlePanelLogTitle')}] ${formatLogTime(Date.now())}`]
  if (stateLabels.length > 0) {
    sections.push(`${t('detail.middlePanelCopyErrorsState')}: ${stateLabels.join(' | ')}`)
  }
  if (items.length > 0) {
    sections.push(`${t('detail.middlePanelCopyErrorsDetail')}:\n${items.map((item) => item.section).join('\n\n')}`)
  }
  return sections.join('\n')
}
